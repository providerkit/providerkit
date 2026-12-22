// The Deepgram speech wire on a fake `fetch`: the request it sends, the format mapping, audio
// named by its bytes, the 2,000-character limit, and failures that name their fix without the
// vendor's words. No network, no real key. The wire shapes mirror live replies checked on
// 2026-12-20.
import { describe, expect, it } from "vitest";
import { isRetryable, ProviderError } from "../src/errors.ts";
import {
  createDeepgramSpeechProvider,
  DEEPGRAM_MAX_INPUT_CHARS,
  listDeepgramVoices,
  SpeechError,
} from "../src/speech.ts";
import type { FetchLike } from "../src/transport.ts";

const text = (value: string) => new TextEncoder().encode(value);
const u16 = (n: number) => Uint8Array.of(n & 255, (n >> 8) & 255);
const u32 = (n: number) => Uint8Array.of(n & 255, (n >> 8) & 255, (n >> 16) & 255, n >>> 24);
const join = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.byteLength;
  }
  return out;
};
/** 240 frames of 24 kHz mono 16-bit audio: 10 ms. */
const wav = () => {
  const fmt = join(
    text("fmt "),
    u32(16),
    u16(1),
    u16(1),
    u32(24_000),
    u32(48_000),
    u16(2),
    u16(16),
  );
  const data = join(text("data"), u32(480), new Uint8Array(480).fill(1));
  const body = join(text("WAVE"), fmt, data);
  return join(text("RIFF"), u32(body.byteLength), body);
};
/** The WAV Deepgram really sends (checked live on 2026-12-20): a placeholder length, not the
 *  file's own size, so `readWav` refuses its numbers. */
const streamingWav = () => {
  const fmt = join(
    text("fmt "),
    u32(16),
    u16(1),
    u16(1),
    u32(24_000),
    u32(48_000),
    u16(2),
    u16(16),
  );
  const data = join(text("data"), u32(0x7fff_ff00), new Uint8Array(480).fill(1));
  const body = join(text("WAVE"), fmt, data);
  return join(text("RIFF"), u32(0x7fff_ff24), body);
};
const mp3 = () => join(Uint8Array.of(0xff, 0xf3, 0x64, 0xc4), new Uint8Array(32));
const aac = () => join(Uint8Array.of(0xff, 0xf1, 0x5a, 0x70), new Uint8Array(32));
const flac = () => join(text("fLaC"), new Uint8Array(32));
const opus = () => {
  const head = join(text("OpusHead"), new Uint8Array(11));
  return join(text("OggS"), new Uint8Array(22), Uint8Array.of(1, head.byteLength), head);
};

function fake(reply: () => Response) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetchImpl: FetchLike = async (input, init) => {
    calls.push({ url: String(input), init });
    return reply();
  };
  return { calls, fetchImpl };
}

const audio = (bytes: Uint8Array, type = "audio/wav") =>
  new Response(new Uint8Array(bytes), { status: 200, headers: { "content-type": type } });
const failure = (status: number, err_code: string, err_msg: string) =>
  new Response(JSON.stringify({ err_code, err_msg, request_id: "r" }), {
    status,
    headers: { "content-type": "application/json" },
  });
const params = (url: string) => Object.fromEntries(new URL(url).searchParams);
const sentHeaders = (init?: RequestInit) => init?.headers as Record<string, string> | undefined;

const deepgram = (fetchImpl: FetchLike, extra: Record<string, unknown> = {}) =>
  createDeepgramSpeechProvider({
    apiKey: "sk_test",
    model: "aura-2-thalia-en",
    fetchImpl,
    ...extra,
  });

async function failureOf(promise: Promise<unknown>): Promise<ProviderError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ProviderError) return error;
    throw error;
  }
  throw new Error("expected the call to fail");
}

/** Everything a log line could print: the error, its cause chain, its own JSON fields. */
function everythingAbout(error: unknown): string {
  const seen = new Set<unknown>();
  const parts: string[] = [];
  for (let e: unknown = error; e !== undefined && !seen.has(e);) {
    seen.add(e);
    parts.push(
      e instanceof Error
        ? `${e.name} ${e.message} ${e.stack ?? ""} ${JSON.stringify(e)}`
        : String(e),
    );
    e = e instanceof Error ? e.cause : undefined;
  }
  return parts.join("\n");
}

describe("Deepgram speech", () => {
  it("sends one request with the voice as the model, the key as a Token and explicit WAV settings", async () => {
    const { calls, fetchImpl } = fake(() => audio(wav()));
    const speech = deepgram(fetchImpl);
    const result = await speech.synthesize({ text: "  Click Settings.  " });
    expect(calls).toHaveLength(1);
    const url = new URL(calls[0]!.url);
    expect(url.origin + url.pathname).toBe("https://api.deepgram.com/v1/speak");
    expect(params(url.href)).toEqual({
      model: "aura-2-thalia-en",
      encoding: "linear16",
      container: "wav",
      sample_rate: "24000",
    });
    expect(calls[0]!.init?.method).toBe("POST");
    expect(sentHeaders(calls[0]!.init)?.authorization).toBe("Token sk_test");
    expect(calls[0]!.init?.redirect).toBe("error");
    expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({ text: "Click Settings." });
    expect(result).toMatchObject({
      format: "wav",
      mimeType: "audio/wav",
      sampleRate: 24_000,
      channels: 1,
      durationMs: 10,
      characters: 15,
      model: "aura-2-thalia-en",
      voice: "aura-2-thalia-en",
    });
    expect(result.bytes).toEqual(wav());
    expect(result.usage).toBeUndefined();
    expect(speech.id).toBe("deepgram");
    expect(speech.model).toBe("aura-2-thalia-en");
  });

  it.each([
    {
      format: "wav",
      query: { encoding: "linear16", container: "wav", sample_rate: "24000" },
      reply: () => audio(wav(), "audio/wav"),
      out: { format: "wav", mimeType: "audio/wav" },
    },
    {
      format: "pcm",
      query: { encoding: "linear16", container: "none", sample_rate: "24000" },
      reply: () => audio(new Uint8Array(480).fill(1), "audio/l16;rate=24000"),
      out: {
        format: "pcm",
        mimeType: "audio/L16;rate=24000",
        sampleRate: 24_000,
        channels: 1,
        durationMs: 10,
      },
    },
    {
      format: "mp3",
      query: { encoding: "mp3" },
      reply: () => audio(mp3(), "audio/mpeg"),
      out: { format: "mp3", mimeType: "audio/mpeg" },
    },
    {
      format: "opus",
      query: { encoding: "opus", container: "ogg" },
      reply: () => audio(opus(), "audio/ogg;codecs=opus"),
      out: { format: "opus", mimeType: "audio/ogg; codecs=opus" },
    },
    {
      format: "aac",
      query: { encoding: "aac" },
      reply: () => audio(aac(), "audio/aac"),
      out: { format: "aac", mimeType: "audio/aac" },
    },
    {
      format: "flac",
      query: { encoding: "flac" },
      reply: () => audio(flac(), "audio/flac"),
      out: { format: "flac", mimeType: "audio/flac" },
    },
  ] as const)(
    "asks for $format with its own encoding, container and rate",
    async ({ format, query, reply, out }) => {
      const { calls, fetchImpl } = fake(reply);
      const result = await deepgram(fetchImpl).synthesize({ text: "Hello.", format });
      expect(params(calls[0]!.url)).toEqual({ model: "aura-2-thalia-en", ...query });
      expect(result).toMatchObject(out);
    },
  );

  it("lets a call name another voice, and reports the one used", async () => {
    const { calls, fetchImpl } = fake(() => audio(wav()));
    const result = await deepgram(fetchImpl).synthesize({
      text: "Hi.",
      voice: "  aura-2-zeus-en  ",
    });
    expect(params(calls[0]!.url).model).toBe("aura-2-zeus-en");
    expect(result).toMatchObject({ model: "aura-2-zeus-en", voice: "aura-2-zeus-en" });
  });

  it("sends a Flux voice to v2, as the default or for one call, and Aura to v1", async () => {
    const { calls, fetchImpl } = fake(() => audio(wav()));
    await deepgram(fetchImpl, { model: "flux-bianca-pt" }).synthesize({ text: "Oi." });
    await deepgram(fetchImpl).synthesize({ text: "Oi.", voice: "flux-bianca-pt" });
    await deepgram(fetchImpl, { model: "flux-bianca-pt" }).synthesize({
      text: "Hi.",
      voice: "aura-2-thalia-en",
    });
    expect(calls.map(({ url }) => new URL(url).pathname)).toEqual([
      "/v2/speak",
      "/v2/speak",
      "/v1/speak",
    ]);
    expect(params(calls[0]!.url)).toEqual({
      model: "flux-bianca-pt",
      encoding: "linear16",
      container: "wav",
      sample_rate: "24000",
    });
  });

  it("labels Deepgram's streaming WAV as wav, with no numbers its header cannot back", async () => {
    const { fetchImpl } = fake(() => audio(streamingWav()));
    const result = await deepgram(fetchImpl).synthesize({ text: "Hello." });
    expect(result.format).toBe("wav");
    expect(result.mimeType).toBe("audio/wav");
    expect(result.sampleRate).toBeUndefined();
    expect(result.channels).toBeUndefined();
    expect(result.durationMs).toBeUndefined();
  });

  it("refuses empty or blank text, and a format it cannot make, before any request", async () => {
    const { calls, fetchImpl } = fake(() => audio(wav()));
    const speech = deepgram(fetchImpl);
    await expect(speech.synthesize({ text: "" })).rejects.toMatchObject({ code: "text_empty" });
    await expect(speech.synthesize({ text: " \n " })).rejects.toMatchObject({
      code: "text_empty",
    });
    await expect(speech.synthesize({ text: "Hi.", format: "ogg" as never })).rejects.toMatchObject({
      code: "format_unsupported",
    });
    expect(calls).toHaveLength(0);
  });

  it("needs a voice: no default model is shipped", async () => {
    const { calls, fetchImpl } = fake(() => audio(wav()));
    for (const model of ["", "   "]) {
      const error = await failureOf(deepgram(fetchImpl, { model }).synthesize({ text: "Hi." }));
      expect(error).toMatchObject({ kind: "invalid", code: "voice_required", shouldRetry: false });
    }
    expect(calls).toHaveLength(0);
  });

  it("refuses an empty or header-unsafe key before any request, without echoing it", async () => {
    const { calls, fetchImpl } = fake(() => audio(wav()));
    for (const apiKey of ["", "sk-abc\nSECRET", "sk-abc\u007fSECRET", "sk-\u00e9-SECRET"]) {
      const error = await failureOf(deepgram(fetchImpl, { apiKey }).synthesize({ text: "Hi." }));
      expect(error).toMatchObject({ kind: "auth", code: "key_invalid", shouldRetry: false });
      expect(everythingAbout(error)).not.toContain("SECRET");
    }
    expect(calls).toHaveLength(0);
  });

  it("refuses a caller who already pressed Stop", async () => {
    const { calls, fetchImpl } = fake(() => audio(wav()));
    const controller = new AbortController();
    controller.abort();
    await expect(
      deepgram(fetchImpl).synthesize({ text: "Hi.", signal: controller.signal }),
    ).rejects.toThrow();
    expect(calls).toHaveLength(0);
  });

  it("bounds the text at Deepgram's 2,000 characters, without putting the text in the error", async () => {
    const { calls, fetchImpl } = fake(() => audio(wav()));
    const speech = deepgram(fetchImpl);
    expect(DEEPGRAM_MAX_INPUT_CHARS).toBe(2_000);
    await speech.synthesize({ text: "x".repeat(2_000) });
    const error = await failureOf(speech.synthesize({ text: "a private sentence".repeat(200) }));
    expect(error).toMatchObject({ kind: "invalid", code: "text_too_long", shouldRetry: false });
    expect(error.message).not.toContain("private");
    expect(calls).toHaveLength(1);
  });

  it("names a 413 as text_too_long when the caller raised the limit, without the vendor's words", async () => {
    const body = JSON.stringify({
      err_code: "Payload Too Large",
      err_msg: "Input text exceeds maximum character limit of 2000. Echo: Private sentence",
    });
    const fetchImpl: FetchLike = async () =>
      new Response(body, { status: 413, headers: { "content-type": "application/json" } });
    const error = await failureOf(
      deepgram(fetchImpl, { maxInputChars: 5_000 }).synthesize({ text: "Private sentence" }),
    );
    expect(error).toMatchObject({
      kind: "invalid",
      status: 413,
      code: "text_too_long",
      shouldRetry: false,
    });
    expect(everythingAbout(error)).not.toContain("Private sentence");
    expect(everythingAbout(error)).not.toContain("Payload");
  });

  it.each([
    [401, "INVALID_AUTH", "Invalid credentials.", "auth"],
    [402, "TTS_PAYMENT_REQUIRED", "Project does not have enough credits", "quota"],
    [
      403,
      "INSUFFICIENT_PERMISSIONS",
      "Project does not have access to the requested model.",
      "model",
    ],
    [429, "TOO_MANY_REQUESTS", "Too many requests. Please try again later", "rate"],
    [400, "Bad Request", "Input text contains no characters.", "invalid"],
  ] as const)(
    "%i %s is %s, with no body or vendor words kept",
    async (status, code, message, kind) => {
      const fetchImpl: FetchLike = async () => failure(status, code, message);
      const error = await failureOf(deepgram(fetchImpl).synthesize({ text: "Hello." }));
      expect(error).toMatchObject({ kind, status, provider: "speech:deepgram" });
      expect(error.body).toBeUndefined();
      expect(everythingAbout(error)).not.toContain(message);
    },
  );

  it("does not replay a 5xx or a lost socket, and keeps the key out of a failed send", async () => {
    const serverError = await failureOf(
      deepgram(async () => failure(503, "SERVICE_UNAVAILABLE", "Unavailable")).synthesize({
        text: "Hi.",
      }),
    );
    expect(serverError).toMatchObject({ kind: "overload", shouldRetry: false });
    expect(isRetryable(serverError)).toBe(false);

    const leaky: FetchLike = () =>
      Promise.reject(new TypeError("Header 'Authorization' has invalid value: 'Token sk_TEST'"));
    const network = await failureOf(
      deepgram(leaky, { baseUrl: "https://user:hunter2@host.example/private" }).synthesize({
        text: "Hi.",
      }),
    );
    expect(network).toMatchObject({ kind: "network", shouldRetry: false });
    expect(network.message).toBe("no response from https://host.example");
    expect(network.cause).toBeUndefined();
    for (const secret of ["sk_TEST", "hunter2", "private"]) {
      expect(everythingAbout(network)).not.toContain(secret);
    }
  });

  it("keeps a 429's wait and leaves it retryable", async () => {
    const fetchImpl: FetchLike = async () =>
      new Response("slow down", { status: 429, headers: { "retry-after": "3" } });
    const error = await failureOf(deepgram(fetchImpl).synthesize({ text: "Hi." }));
    expect(error).toMatchObject({ kind: "rate", retryAfterMs: 3000 });
    expect(isRetryable(error)).toBe(true);
  });

  it("refuses a 200 that holds JSON or text instead of audio, even when raw pcm was asked for", async () => {
    for (const [body, type, expected] of [
      ['{"error":{"message":"Rate limit reached"}}', "application/json", { kind: "rate" }],
      ['{"detail":"no audio"}', "application/json", { code: "bad_audio", shouldRetry: false }],
      ["<html>proxy</html>", "text/html", { code: "bad_audio", shouldRetry: false }],
    ] as const) {
      const fetchImpl: FetchLike = async () =>
        new Response(body, { status: 200, headers: { "content-type": type } });
      const error = await failureOf(deepgram(fetchImpl).synthesize({ text: "Hi.", format: "pcm" }));
      expect(error).toBeInstanceOf(SpeechError);
      expect(error).toMatchObject(expected);
    }
  });

  it("calls an empty reply empty_audio and does not replay it", async () => {
    const fetchImpl: FetchLike = async () => audio(new Uint8Array(0), "audio/wav");
    const error = await failureOf(deepgram(fetchImpl).synthesize({ text: "Hi." }));
    expect(error).toBeInstanceOf(SpeechError);
    expect(error).toMatchObject({ kind: "overload", code: "empty_audio", shouldRetry: false });
  });
});

const catalog = {
  stt: [{ name: "nova-3", canonical_name: "nova-3" }],
  tts: [
    {
      name: "agathe",
      canonical_name: "aura-2-agathe-fr",
      architecture: "aura-2",
      languages: ["fr", "fr-FR", "fr"],
      metadata: {
        accent: "French",
        display_name: "Agathe",
        color: "#24a3e3",
        image: "https://cdn.example/agathe.png",
        sample: "https://cdn.example/agathe.wav",
        tags: ["feminine", "feminine", "friendly"],
        use_cases: ["Interview", "Casual Chat"],
      },
    },
    {
      name: "amalthea",
      canonical_name: "aura-2-amalthea-en",
      architecture: "aura-2",
      languages: ["en", "en-US"],
      metadata: {
        accent: "American",
        sample: "http://insecure.example/x.wav",
        tags: ["feminine"],
        use_cases: ["Interview"],
      },
    },
    { canonical_name: "", name: "broken" },
    { name: "no-id", metadata: { display_name: "No Id" } },
    { name: "repeat", canonical_name: "aura-2-agathe-fr" },
    { name: "zeus", canonical_name: "aura-2-zeus-en", architecture: "aura-2", metadata: null },
  ],
};

/** One reply per catalog path, as the live API gives them. */
function catalogs(replies: { v1: () => Response; v2: () => Response }) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetchImpl: FetchLike = async (input, init) => {
    const url = String(input);
    calls.push({ url, init });
    return url.includes("/v2/") ? replies.v2() : replies.v1();
  };
  return { calls, fetchImpl };
}
const flux = {
  tts: [
    {
      name: "bianca",
      canonical_name: "flux-bianca-pt",
      architecture: "flux-tts",
      languages: ["pt", "pt-BR"],
      metadata: {
        accent: "Brazilian",
        display_name: "Bianca",
        sample: "https://cdn.example/bianca.mp3",
        tags: ["feminine"],
        use_cases: ["Narration"],
      },
    },
  ],
};

describe("listDeepgramVoices", () => {
  it("lists Aura from v1, then Flux from v2, with the key as a Token", async () => {
    const { calls, fetchImpl } = catalogs({
      v1: () => Response.json(catalog),
      v2: () => Response.json(flux),
    });
    const voices = await listDeepgramVoices({ apiKey: "sk_test", fetchImpl });
    expect(calls.map(({ url }) => url)).toEqual([
      "https://api.deepgram.com/v1/models",
      "https://api.deepgram.com/v2/models",
    ]);
    for (const { init } of calls) {
      expect(sentHeaders(init)?.authorization).toBe("Token sk_test");
      expect(init?.redirect).toBe("error");
    }
    expect(voices).toEqual([
      {
        id: "aura-2-agathe-fr",
        name: "Agathe",
        architecture: "aura-2",
        languages: ["fr", "fr-FR"],
        accent: "French",
        tags: ["feminine", "friendly"],
        useCases: ["Interview", "Casual Chat"],
        sampleUrl: "https://cdn.example/agathe.wav",
      },
      {
        id: "aura-2-amalthea-en",
        name: "amalthea",
        architecture: "aura-2",
        languages: ["en", "en-US"],
        accent: "American",
        tags: ["feminine"],
        useCases: ["Interview"],
      },
      {
        id: "aura-2-zeus-en",
        name: "zeus",
        architecture: "aura-2",
        languages: [],
        tags: [],
        useCases: [],
      },
      {
        id: "flux-bianca-pt",
        name: "Bianca",
        architecture: "flux-tts",
        languages: ["pt", "pt-BR"],
        accent: "Brazilian",
        tags: ["feminine"],
        useCases: ["Narration"],
        sampleUrl: "https://cdn.example/bianca.mp3",
      },
    ]);
  });

  it("lists v1 alone when the server has no v2 catalog, and fails on any other v2 error", async () => {
    const missing = catalogs({
      v1: () => Response.json(catalog),
      v2: () => new Response("Not found", { status: 404 }),
    });
    const voices = await listDeepgramVoices({ apiKey: "k", fetchImpl: missing.fetchImpl });
    expect(voices.map(({ id }) => id)).toEqual([
      "aura-2-agathe-fr",
      "aura-2-amalthea-en",
      "aura-2-zeus-en",
    ]);
    const refused = catalogs({
      v1: () => Response.json(catalog),
      v2: () => failure(401, "INVALID_AUTH", "Invalid credentials."),
    });
    expect(
      await failureOf(listDeepgramVoices({ apiKey: "k", fetchImpl: refused.fetchImpl })),
    ).toMatchObject({ kind: "auth", status: 401 });
  });

  it("stops the other catalog when one fails, and hides a page that is not JSON", async () => {
    let stopped = false;
    const fetchImpl: FetchLike = (url, init) =>
      String(url).endsWith("/v2/models")
        ? new Promise((_, reject) => {
            init?.signal?.addEventListener("abort", () => {
              stopped = true;
              reject(new DOMException("Aborted", "AbortError"));
            });
          })
        : Promise.resolve(new Response("VENDOR<!doctype html>"));
    const error = await failureOf(listDeepgramVoices({ apiKey: "k", fetchImpl }));
    expect(error).toMatchObject({ kind: "invalid", shouldRetry: false });
    expect(everythingAbout(error)).not.toContain("VENDOR");
    expect(stopped).toBe(true);
  });

  it("keeps a sample URL only when a page can play it as it is", async () => {
    const kept = "https://cdn.example/voice.wav";
    const fetchImpl: FetchLike = async () =>
      Response.json({
        tts: [
          { canonical_name: "ok", metadata: { sample: " HTTPS://CDN.example/voice.wav " } },
          { canonical_name: "http", metadata: { sample: "http://cdn.example/voice.wav" } },
          { canonical_name: "js", metadata: { sample: "javascript:alert(1)" } },
          { canonical_name: "creds", metadata: { sample: "https://user:pass@cdn.example/v.wav" } },
          {
            canonical_name: "long",
            metadata: { sample: `https://cdn.example/${"a".repeat(2100)}` },
          },
        ],
      });
    const voices = await listDeepgramVoices({ apiKey: "sk_test", fetchImpl });
    expect(voices[0]!.sampleUrl).toBe(kept);
    for (const voice of voices.slice(1)) expect(voice).not.toHaveProperty("sampleUrl");
  });

  it("returns an empty list when the reply carries no tts catalog", async () => {
    const fetchImpl: FetchLike = async () => Response.json({ stt: [] });
    expect(await listDeepgramVoices({ apiKey: "sk_test", fetchImpl })).toEqual([]);
  });

  it("refuses an empty or header-unsafe key before any request", async () => {
    const { calls, fetchImpl } = fake(() => Response.json(catalog));
    for (const apiKey of ["", "sk\nSECRET", "sk\u200bSECRET"])
      await expect(listDeepgramVoices({ apiKey, fetchImpl })).rejects.toMatchObject({
        kind: "auth",
        code: "key_invalid",
        shouldRetry: false,
      });
    expect(calls).toHaveLength(0);
  });

  it("throws auth for a wrong key without keeping the vendor's words", async () => {
    const fetchImpl: FetchLike = async () =>
      failure(401, "INVALID_AUTH", "Invalid credentials. sk_SECRET");
    const error = await failureOf(listDeepgramVoices({ apiKey: "sk_test", fetchImpl }));
    expect(error).toMatchObject({ kind: "auth", status: 401 });
    expect(error.body).toBeUndefined();
    expect(everythingAbout(error)).not.toContain("Invalid credentials");
    expect(everythingAbout(error)).not.toContain("sk_SECRET");
  });

  it("names no URL and keeps no cause when nothing answered", async () => {
    const fetchImpl: FetchLike = () =>
      Promise.reject(new TypeError("Header has invalid value: sk_SECRET"));
    const error = await failureOf(listDeepgramVoices({ apiKey: "sk_test", fetchImpl }));
    expect(error).toMatchObject({ kind: "network" });
    expect(error.message).toBe("no response from https://api.deepgram.com");
    expect(error.cause).toBeUndefined();
    expect(everythingAbout(error)).not.toContain("sk_SECRET");
  });
});
