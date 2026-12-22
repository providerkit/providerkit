// The Deepgram speech wire: POST {base}/v2/speak for Flux voices, {base}/v1/speak for Aura, JSON
// in, audio bytes out, billed per character. One request per call; speech-core.ts says why.
// Deepgram is not a chat preset, so it has its own constructor instead of a preset row, as
// ElevenLabs does. Deepgram names its voices as model ids (`flux-haley-en`, `aura-2-thalia-en`):
// there is no default here, and `listDeepgramVoices` reads the live catalogs: Flux from
// `GET /v2/models`, Aura from `GET /v1/models`.
import { attributionHeaders, type Attribution } from "../attribution.ts";
import { ProviderError } from "../errors.ts";
import {
  asRecord,
  checkApiKey,
  DEFAULT_SPEECH_LIMITS,
  describeAudio,
  notAudio,
  prepareSpeech,
  resolveLimits,
  safeAudioUrl,
  SPEECH_FORMATS,
  synthesizeOnce,
  type SpeechFormat,
  type SpeechLimits,
  type SpeechProvider,
} from "../speech-core.ts";
import { apiUrl, getJson, postBytes, withDeadline, type FetchLike } from "../transport.ts";

export interface DeepgramSpeechConfig extends SpeechLimits, Attribution {
  apiKey: string;
  /** The voice model, such as one `listDeepgramVoices` returned (`flux-haley-en`,
   *  `aura-2-thalia-en`). No default is shipped: Deepgram's catalog changes without a release here, and a call can
   *  name another voice in `request.voice`. */
  model: string;
  /** Default `https://api.deepgram.com`. A self-hosted Deepgram is passed whole. */
  baseUrl?: string;
  /** Used when a call names no format. Default "wav". */
  format?: SpeechFormat;
  headers?: Record<string, string>;
  /** Swapped in tests, or to route through a proxy. Defaults to global fetch. */
  fetchImpl?: FetchLike;
}

/** Deepgram's documented text limit: 2,000 characters per REST request, HTTP 413 past it.
 *  The live API answers "Input text exceeds maximum character limit of 2000." (2026-12-20). */
export const DEEPGRAM_MAX_INPUT_CHARS = 2_000;
const DEFAULT_BASE = "https://api.deepgram.com";

/** Flux voices answer only on v2, Aura and Aura-2 only on v1. The voice id names its family. */
const speakPath = (voice: string) => (voice.startsWith("flux-") ? "/v2/speak" : "/v1/speak");

// What each format asks for. Sent in full on every call: Deepgram's own default when nothing
// is named is mp3 (checked live on 2026-12-20), not the WAV this package promises. A rate is
// sent only where linear16 takes the one we state: mp3, opus and aac fix their own rate, and
// flac's documented rates do not include 24 kHz.
interface FormatQuery {
  encoding: string;
  container?: string;
  sample_rate?: number;
}
const FORMAT: Record<SpeechFormat, FormatQuery> = {
  wav: { encoding: "linear16", container: "wav", sample_rate: 24_000 },
  pcm: { encoding: "linear16", container: "none", sample_rate: 24_000 },
  mp3: { encoding: "mp3" },
  opus: { encoding: "opus", container: "ogg" },
  aac: { encoding: "aac" },
  flac: { encoding: "flac" },
};
const FORMATS = SPEECH_FORMATS;

export function createDeepgramSpeechProvider(config: DeepgramSpeechConfig): SpeechProvider {
  const provider = "speech:deepgram";
  const baseUrl = config.baseUrl ?? DEFAULT_BASE;
  const limits = resolveLimits(config, {
    maxInputChars: DEEPGRAM_MAX_INPUT_CHARS,
    maxAudioBytes: DEFAULT_SPEECH_LIMITS.maxAudioBytes,
    timeoutMs: DEFAULT_SPEECH_LIMITS.timeoutMs,
  });
  return {
    id: "deepgram",
    model: config.model,
    async synthesize(request) {
      checkApiKey(provider, config.apiKey, true);
      const { text, voice, format } = prepareSpeech(provider, request, {
        apiKey: config.apiKey,
        // Deepgram's voice is the model: `model` sets the default, a call's `voice` overrides it.
        voice: config.model,
        format: config.format,
        maxInputChars: limits.maxInputChars,
        formats: FORMATS,
      });
      return synthesizeOnce(provider, limits.timeoutMs, request, async (signal) => {
        const url = new URL(apiUrl(baseUrl, speakPath(voice)));
        url.searchParams.set("model", voice);
        for (const [key, value] of Object.entries(FORMAT[format])) {
          url.searchParams.set(key, String(value));
        }
        const { bytes, contentType } = await postBytes({
          url: url.href,
          headers: {
            authorization: `Token ${config.apiKey}`,
            ...attributionHeaders(config, config.headers),
            ...config.headers,
          },
          body: { text },
          provider,
          signal,
          redirect: "error",
          maxBytes: limits.maxAudioBytes,
          // Drops the vendor's words, the body and the URL: an error can echo the text sent.
          redactErrors: true,
          ...(config.fetchImpl ? { fetchImpl: config.fetchImpl } : {}),
        }).catch((error: unknown) => {
          throw named(provider, error);
        });
        // A JSON or text body that came with a 200 is no audio, whatever was asked for.
        const problem = notAudio(provider, bytes, contentType);
        if (problem) throw problem;
        const result = describeAudio(provider, bytes, format, {
          model: voice,
          voice,
          characters: text.length,
          ...(format === "pcm" ? { sampleRate: 24_000, channels: 1 } : {}),
        });
        signal.throwIfAborted();
        return result;
      });
    },
  };
}

/**
 * A 413 is Deepgram's text limit, named as the fix. `redactErrors` has already dropped the
 * vendor's words and kept the status, so the code is read from the status alone.
 */
function named(provider: string, error: unknown): unknown {
  if (error instanceof ProviderError && error.status === 413) {
    return new ProviderError(
      provider,
      "invalid",
      `${provider}: the text is longer than Deepgram's ${DEEPGRAM_MAX_INPUT_CHARS}-character limit for one request. Shorten it`,
      { status: 413, code: "text_too_long", shouldRetry: false },
    );
  }
  return error;
}

/** A voice the key can use. Deepgram's reference calls it a TTS model: `id` is its
 *  `canonical_name`, the `model` query value on a speech request. */
export interface DeepgramVoice {
  id: string;
  /** The display name when Deepgram sends one, else the short name, else the id. */
  name: string;
  /** The model family, such as "flux-tts" or "aura-2". */
  architecture?: string;
  languages: string[];
  accent?: string;
  tags: string[];
  useCases: string[];
  /** A short audio sample of the voice, kept only as an `https:` URL of at most 2,048
   *  characters with no user name or password, so a page can play it in `<audio src>` as it
   *  is. Absent when Deepgram sends none, or sends anything else. */
  sampleUrl?: string;
}

const LIST_TIMEOUT_MS = 30_000;

const str = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
};

/** Strings from a list, trimmed, empty entries dropped, in order, no repeats. */
function strings(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    const entry = str(item);
    if (!entry || seen.has(entry)) continue;
    seen.add(entry);
    out.push(entry);
  }
  return out;
}

/** Kind, status and retry timing survive; the vendor's words, body and URL do not. */
function redacted(provider: string, baseUrl: string, error: unknown): unknown {
  // The parser quotes the body it could not read, such as a proxy's HTML page.
  if (error instanceof SyntaxError)
    return new ProviderError(provider, "invalid", `${provider}: the voice list was not JSON`, {
      shouldRetry: false,
    });
  if (!(error instanceof ProviderError)) return error;
  if (error.kind === "network")
    return new ProviderError(provider, "network", `no response from ${new URL(baseUrl).origin}`);
  if (error.kind === "timeout") return new ProviderError(provider, "timeout", error.message);
  return new ProviderError(provider, error.kind, `${provider} ${error.status ?? ""}`.trim(), {
    status: error.status,
    shouldRetry: error.shouldRetry,
    retryAfterMs: error.retryAfterMs,
    resetAtMs: error.resetAtMs,
    window: error.window,
  });
}

/**
 * The text-to-speech voices Deepgram serves now: Aura (`GET /v1/models`), then Flux
 * (`GET /v2/models`); `tts` only, `stt` is the transcription catalog. Nothing is hardcoded. Each
 * voice comes with its model family, languages, accent, tags, use cases and, when there is one, a
 * sample URL a page can play as it is. A server with no v2 catalog (404), such as an older
 * self-hosted one, lists what v1 holds. Failures throw a `ProviderError` the way a speech call
 * does, but a list is no proof that the key works: Deepgram's catalogs answered a wrong key on
 * 2026-12-22.
 */
export async function listDeepgramVoices(config: {
  apiKey: string;
  baseUrl?: string;
  signal?: AbortSignal;
  fetchImpl?: FetchLike;
}): Promise<DeepgramVoice[]> {
  const provider = "speech:deepgram";
  checkApiKey(provider, config.apiKey, true);
  const baseUrl = config.baseUrl ?? DEFAULT_BASE;
  const catalog = async (path: string, signal: AbortSignal): Promise<unknown[]> => {
    const page = asRecord(
      await getJson({
        url: apiUrl(baseUrl, path),
        headers: { authorization: `Token ${config.apiKey}` },
        provider,
        redirect: "error",
        signal,
        ...(config.fetchImpl ? { fetchImpl: config.fetchImpl } : {}),
      }),
    );
    return Array.isArray(page?.tts) ? page.tts : [];
  };
  // One catalog's failure ends the list, so the other request has no reason to go on.
  const settled = new AbortController();
  const pages = await withDeadline(provider, LIST_TIMEOUT_MS, config.signal, (deadline) => {
    const signal = AbortSignal.any([deadline, settled.signal]);
    return Promise.all([
      catalog("/v1/models", signal),
      catalog("/v2/models", signal).catch((error: unknown) => {
        if (error instanceof ProviderError && error.status === 404) return [];
        throw error;
      }),
    ]);
  })
    .catch((error: unknown) => {
      throw redacted(provider, baseUrl, error);
    })
    .finally(() => settled.abort());
  const voices: DeepgramVoice[] = [];
  const seen = new Set<string>();
  for (const raw of pages.flat()) {
    const entry = asRecord(raw);
    const id = str(entry?.canonical_name);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const metadata = asRecord(entry?.metadata);
    const name = str(metadata?.display_name) ?? str(entry?.name) ?? id;
    const architecture = str(entry?.architecture);
    const accent = str(metadata?.accent);
    const sampleUrl = safeAudioUrl(metadata?.sample);
    voices.push({
      id,
      name,
      ...(architecture ? { architecture } : {}),
      languages: strings(entry?.languages),
      ...(accent ? { accent } : {}),
      tags: strings(metadata?.tags),
      useCases: strings(metadata?.use_cases),
      ...(sampleUrl ? { sampleUrl } : {}),
    });
  }
  return voices;
}
