// The OpenAI speech wire: POST {base}/audio/speech, JSON in, audio bytes out.
// Serves OpenAI, OpenRouter and any server that copies the route (a local Kokoro,
// a proxy). One request per call; speech-core.ts says why.
import { attributionHeaders, type Attribution } from "../attribution.ts";
import {
  describeAudio,
  notAudio,
  prepareSpeech,
  resolveLimits,
  SPEECH_FORMATS,
  synthesizeOnce,
  type SpeechFormat,
  type SpeechLimits,
  type SpeechProvider,
} from "../speech-core.ts";
import { apiUrl, postBytes, versionedPath, type FetchLike } from "../transport.ts";

export interface OpenAISpeechConfig extends SpeechLimits, Attribution {
  /** "" sends no Authorization header, for a local server that wants none. */
  apiKey: string;
  model: string;
  /** Default `https://api.openai.com`. */
  baseUrl?: string;
  /** Default `/v1/audio/speech`, or `/audio/speech` when the base already ends in a version. */
  path?: string;
  /** The preset id. Names the provider in errors and on `SpeechProvider.id`. Default "openai". */
  id?: string;
  /** Used when a call names no voice. */
  voice?: string;
  /** Used when a call names no format. Default "wav". It is always sent: each host's own
   *  default differs (mp3, wav, pcm), and "I never asked" must not choose for the caller. */
  format?: SpeechFormat;
  headers?: Record<string, string>;
  /** Swapped in tests, or to route through a proxy. Defaults to global fetch. */
  fetchImpl?: FetchLike;
}

export function createOpenAISpeechProvider(config: OpenAISpeechConfig): SpeechProvider {
  const id = config.id ?? "openai";
  const provider = `speech:${id}`;
  const baseUrl = config.baseUrl ?? "https://api.openai.com";
  const limits = resolveLimits(config);
  return {
    id,
    model: config.model,
    async synthesize(request) {
      const { text, voice, format } = prepareSpeech(provider, request, {
        apiKey: config.apiKey,
        voice: config.voice,
        format: config.format,
        maxInputChars: limits.maxInputChars,
        formats: SPEECH_FORMATS,
      });
      return synthesizeOnce(provider, limits.timeoutMs, request, async (signal) => {
        const { bytes, contentType } = await postBytes({
          url: apiUrl(baseUrl, config.path ?? versionedPath(baseUrl, "/audio/speech")),
          headers: {
            ...(config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : {}),
            ...attributionHeaders(config, config.headers),
            ...config.headers,
          },
          body: { model: config.model, input: text, voice, response_format: format },
          provider,
          signal,
          redirect: "error",
          maxBytes: limits.maxAudioBytes,
          redactErrors: true,
          ...(config.fetchImpl ? { fetchImpl: config.fetchImpl } : {}),
        });
        // A failure inside a 200 is still a failure (invariant 11).
        const problem = notAudio(provider, bytes, contentType);
        if (problem) throw problem;
        const result = describeAudio(provider, bytes, format, {
          model: config.model,
          voice,
          characters: text.length,
        });
        signal.throwIfAborted();
        return result;
      });
    },
  };
}
