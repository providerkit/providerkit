/**
 * Provider presets: hand-curated, wire-level facts only.
 *
 * A preset is everything `createPresetProvider` needs to speak to one
 * endpoint: which adapter shape it speaks, its API root, how the credential
 * rides, and what it is called. Deliberately absent: prices (invariant 9;
 * they drift on a vendor's schedule and a wrong number in a library is a
 * wrong number in everyone's ledger), icons, colors, marketing names, and
 * sign-in flows (an `oauth` preset expects the CALLER to hand over an access
 * token; `@providerkit/core/auth` is how to get and renew one).
 *
 * Sources: the coding-plan endpoints and auth quirks are measured
 * (tabrunner's extension + this repo's adopters, 2026-09). Model catalogs are
 * intentionally absent: query `listModels` (or `listChatGPTModels` /
 * `listAntigravityModels` / `listElevenLabsModels`) against the live endpoint
 * instead of shipping a hardcoded list. Every adapter takes a per-call model.
 *
 * Azure is deliberately ABSENT: its base URL is per-deployment
 * (`https://<resource>.openai.azure.com`), so no static preset can carry it.
 * Point createOpenAIProvider's baseUrl at your resource instead.
 */
import type { ImageLimits } from "./image.ts";
import type { SpeechFormat, SpeechShape } from "./speech-core.ts";
import type { TranscriptionShape } from "./transcription-core.ts";

export type PresetShape = "anthropic" | "openai" | "responses" | "gemini";

/**
 * How the credential reaches the endpoint.
 * - `key`: the vendor's native key header (Anthropic reads `x-api-key`,
 *   Gemini `x-goog-api-key`); the OpenAI shapes have only Bearer, so they
 *   never use this.
 * - `bearer`: `Authorization: Bearer`, the OpenAI shapes' only mode, and the
 *   coding-plan gateways' mode on the Anthropic wire (measured: Z.ai's coding
 *   endpoint ignores `x-api-key` and reads Bearer).
 * - `oauth`: same wire as `bearer`, but the token is a short-lived access
 *   token from a sign-in flow (see `@providerkit/core/auth`). The preset may carry the beta
 *   headers that switch the endpoint into OAuth mode.
 */
export type PresetAuth = "key" | "bearer" | "oauth";

/**
 * One wire a preset serves besides its own. A gateway that puts different
 * models on different wires (OpenCode Go) lists the exceptions here, and the
 * preset's own `shape` and `baseUrl` serve every other model.
 */
export interface PresetRoute {
  /** The model ids this route serves, matched by prefix. */
  prefixes: readonly string[];
  shape: PresetShape;
  baseUrl: string;
  path?: string;
  /** Defaults to the preset's `auth`. */
  auth?: PresetAuth;
}

/**
 * What a preset's endpoint can do besides chat: make speech. Absent means it
 * cannot, or that nobody has read its documentation yet. `createSpeechProvider`
 * (from `@providerkit/core/speech`) is what reads this.
 *
 * These are facts about the vendor's own host. A caller who points the preset at
 * another host with `baseUrl` gets none of the defaults below, because a default
 * model or voice belongs to the host that documented it.
 */
export interface PresetSpeech {
  shape: SpeechShape;
  /** Defaults to the preset's own `baseUrl`. */
  baseUrl?: string;
  /** Only when the vendor documents one. */
  defaultModel?: string;
  /** A default voice, only when one voice works on every model. */
  defaultVoice?: string;
  /** The vendor's full voice list, only when it publishes one. */
  voices?: readonly string[];
  /** The vendor's documented text limit. Absent: the package's 4,096. */
  maxInputChars?: number;
  /** For a host whose accepted formats do not include "wav". */
  defaultFormat?: SpeechFormat;
}

/**
 * What a preset's endpoint can do besides chat: turn a recording into text. Absent means it
 * cannot, or that nobody has read its documentation yet. `createTranscriptionProvider` (from
 * `@providerkit/core/transcription`) is what reads this. Like `PresetSpeech`, these are facts
 * about the vendor's own host, and none of them follow a caller who sets `baseUrl`.
 */
export interface PresetTranscription {
  shape: TranscriptionShape;
  /** Defaults to the preset's own `baseUrl`. */
  baseUrl?: string;
  /** The model the vendor recommends, when it names one. */
  defaultModel?: string;
}

export interface ProviderPreset {
  /** Adapter wire format. */
  shape: PresetShape;
  /** API root. If it ends with /v1, /v4 or another version segment, the
   *  adapter automatically routes to /chat/completions instead of /v1/chat/completions. */
  baseUrl: string;
  /** Explicit path override when a gateway has custom routing. */
  path?: string;
  auth: PresetAuth;
  /** Fallback when the caller passes no model. */
  defaultModel?: string;
  /** Static protocol headers the endpoint requires (e.g. OAuth beta flags).
   *  Per-request headers (request ids, account ids) are the caller's. */
  headers?: Record<string, string>;
  /** True when the endpoint hard-400s image parts (measured on DeepSeek). */
  textOnly?: boolean;
  /** Anthropic-shape dialect: say "no thinking" with an explicit
   *  `thinking: { type: "disabled" }` marker when effort is none. For
   *  endpoints where an absent field means the model's default, with thinking
   *  on for reasoning-mandatory models (measured on Z.ai's coding endpoint:
   *  omit → thinking block; disabled → none). Leave it unset for native
   *  Anthropic: the adapter spells none per Claude model, and ignores this
   *  flag for every Claude from 4.6 on. */
  explicitNone?: boolean;
  /** Output ceiling when the caller sets none. Thinking and the answer share
   *  it, so a model that reasons past the adapter's default ends the turn with
   *  neither text nor a tool call. */
  maxTokens?: number;
  /** Header that carries `StreamOptions.sessionId`, for gateways that route
   *  and cache per conversation and refuse a call without it (OpenCode Go:
   *  `MissingSessionID`, measured 2026-09-27). */
  sessionHeader?: string;
  /** Wires for model ids that don't use the preset's own `shape`. The first
   *  route with a matching prefix serves the model. A model on a different wire
   *  than the one the provider was built for is refused with `invalid`, so a
   *  per-call `model` can't send a request to an endpoint that would 404 it. */
  routes?: readonly PresetRoute[];
  /** Default model chain when the caller names neither `model` nor `models`:
   *  the first answers, the rest take over (same key) when it fails. */
  rotation?: readonly string[];
  /** Responses shape: what the backend accepts as an image, for backends that
   *  fail a whole request over one image they won't take. */
  imageLimits?: ImageLimits;
  /** Responses shape: ask for the encrypted reasoning items, and send them back
   *  on the next turn. Only for backends that take `include`; `chatgpt` is the
   *  one that does, and Go and Grok may refuse it. */
  replayReasoning?: boolean;
  /** OpenAI shape: send `X-Initiator` (`user` or `agent`) on every call. GitHub
   *  Copilot bills a premium request per `user` turn. */
  initiatorHeader?: boolean;
  /** OpenAI shape: never send `temperature` or `top_p`, for an endpoint that
   *  fixes its own sampling and answers the fields with an error. */
  noSampling?: boolean;
  /** Text to speech on this endpoint. See `PresetSpeech`. */
  speech?: PresetSpeech;
  /** Speech to text on this endpoint. See `PresetTranscription`. */
  transcription?: PresetTranscription;
}

export const PROVIDER_PRESETS = {
  // ── Keyed, native shapes ────────────────────────────────────────────────
  anthropic: {
    shape: "anthropic",
    baseUrl: "https://api.anthropic.com",
    auth: "key",
    defaultModel: "claude-sonnet-5",
  },
  openai: {
    shape: "openai",
    baseUrl: "https://api.openai.com",
    auth: "key",
    defaultModel: "gpt-5.6-sol",
    // Source: OpenAI's speech reference and text-to-speech guide, read 2026-11-02.
    // OpenAI shuts all three models down on 2027-01-06 (its deprecations page), and
    // names a Realtime model as the replacement, which `/audio/speech` cannot reach.
    // After that date this row is useful only for OpenAI-compatible servers reached
    // through `baseUrl`. Remove the OpenAI ids then.
    speech: {
      shape: "openai",
      defaultModel: "gpt-4o-mini-tts",
      // `alloy` works on all three models. `tts-1` and `tts-1-hd` take only nine of the thirteen.
      defaultVoice: "alloy",
      voices: [
        "alloy",
        "ash",
        "ballad",
        "coral",
        "echo",
        "fable",
        "onyx",
        "nova",
        "sage",
        "shimmer",
        "verse",
        "marin",
        "cedar",
      ],
      maxInputChars: 4096,
    },
    // Source: OpenAI's speech-to-text guide and transcription reference, read 2026-11-11. The
    // guide recommends `gpt-transcribe`, and says the other four shut down on 2027-02-26.
    transcription: {
      shape: "openai",
      defaultModel: "gpt-transcribe",
    },
  },
  google: {
    // Native Generative Language REST — the adapter authenticates with
    // `x-goog-api-key` (NOT Bearer) and fixes its own /v1… paths.
    shape: "gemini",
    baseUrl: "https://generativelanguage.googleapis.com",
    auth: "key",
    defaultModel: "gemini-3.1-pro-preview",
    // Source: Google's speech generation guide, read 2026-11-02. Query
    // `listModels({ preset: "google", apiKey, modality: "speech" })` for the live TTS catalog.
    speech: {
      shape: "gemini",
      defaultModel: "gemini-3.8-flash-tts",
      defaultVoice: "Kore",
      // The guide's thirty prebuilt voices, in its order.
      voices: [
        "Zephyr",
        "Puck",
        "Charon",
        "Kore",
        "Fenrir",
        "Leda",
        "Orus",
        "Aoede",
        "Callirrhoe",
        "Autonoe",
        "Enceladus",
        "Iapetus",
        "Umbriel",
        "Algieba",
        "Despina",
        "Erinome",
        "Algenib",
        "Rasalgethi",
        "Laomedeia",
        "Achernar",
        "Alnilam",
        "Schedar",
        "Gacrux",
        "Pulcherrima",
        "Achird",
        "Zubenelgenubi",
        "Vindemiatrix",
        "Sadachbia",
        "Sadaltager",
        "Sulafat",
      ],
    },
  },
  /** Gemini behind its OpenAI-compatible route, for codebases
   *  that only speak the openai shape. */
  "google-openai": {
    shape: "openai",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    auth: "key",
    noSampling: true,
    defaultModel: "gemini-3.1-pro-preview",
  },
  deepseek: {
    shape: "openai",
    baseUrl: "https://api.deepseek.com",
    auth: "key",
    // Measured 2026-09-13 via /models on live key: first-party serves only
    // deepseek-flash and deepseek-v4-pro. v4.1-flash is OpenRouter/Baseten.
    defaultModel: "deepseek-flash",
    // Text-only API — an image part in the body is a hard 400 (measured).
    textOnly: true,
  },
  openrouter: {
    shape: "openai",
    baseUrl: "https://openrouter.ai/api",
    auth: "key",
    defaultModel: "deepseek/deepseek-v4.1-flash",
    // An absent `max_tokens` is not "no limit" here. OpenRouter holds each paid call's cost up
    // front, counting "the completion tokens allowed by `max_tokens` up to a fixed per-request
    // cap (the cap is used when `max_tokens` is not set)" (its limits page, read 2026-11-19, which
    // gives the cap no value). On a low balance that hold alone answers 402. An adopter's error
    // watcher got one on 2026-09-10: "You requested up to 131072 tokens", the whole window
    // `z-ai/glm-5.3-flash` had then, for an answer of a few thousand. So this ceiling shrinks the
    // hold only while the cap is above 32,000. It stops a runaway either way. 32,000 is that
    // adopter's chat ceiling, from 60 days of its output: p99 16,389 tokens on GLM 5.3 Flash and
    // 9,565 on DeepSeek V4 Flash, a longest real answer of 33,429 (which this cuts), and one
    // runaway call that returned 131,072. A caller sets its own `maxTokens` in two cases, both as
    // of 2026-11-19. The ceiling has to fit in the window beside the prompt, so a prompt within
    // 32,000 tokens of a model's window fails as `context`; the models above have windows of
    // 500,000 or more. And "if you set `max_tokens`, then OpenRouter will only route to providers
    // that support a response of that length" (its provider routing page): 57 of the 479 models
    // it listed had no host that writes 32,000 (`openai/gpt-4o-mini` stops at 16,384), and every
    // host of every model above writes 65,536 or more. 16,384 would keep gpt-4o-mini, and cut
    // about one in a hundred of those GLM answers.
    maxTokens: 32_000,
    // Source: OpenRouter's text-to-speech guide, read 2026-11-02. It takes mp3 or pcm
    // (its own default is pcm), and some models take only one: Gemini TTS and HeyGen
    // answer 400 to mp3, MiniMax to pcm. This row asks for mp3, so a Gemini TTS model
    // here needs `format: "pcm"`, and a pcm reply states no sample rate. No default
    // model or voice: both depend on the speech model chosen, and
    // `GET /api/v1/models?output_modalities=speech` lists them.
    speech: { shape: "openai", defaultFormat: "mp3" },
  },
  groq: {
    shape: "openai",
    baseUrl: "https://api.groq.com/openai/v1",
    auth: "key",
    defaultModel: "llama-3.3-70b-versatile",
  },
  mistral: {
    shape: "openai",
    baseUrl: "https://api.mistral.ai/v1",
    auth: "key",
    defaultModel: "devstral-2512",
  },
  xai: {
    shape: "openai",
    baseUrl: "https://api.x.ai/v1",
    auth: "key",
    defaultModel: "grok-4.6",
  },
  together: {
    shape: "openai",
    baseUrl: "https://api.together.xyz/v1",
    auth: "key",
    defaultModel: "MiniMaxAI/MiniMax-M3",
  },
  fireworks: {
    shape: "openai",
    baseUrl: "https://api.fireworks.ai/inference/v1",
    auth: "key",
    defaultModel: "accounts/fireworks/models/deepseek-v4p1-flash",
  },
  cerebras: {
    shape: "openai",
    baseUrl: "https://api.cerebras.ai/v1",
    auth: "key",
    defaultModel: "gpt-oss-120b",
  },
  moonshot: {
    shape: "openai",
    baseUrl: "https://api.moonshot.ai/v1",
    auth: "key",
    defaultModel: "kimi-k2.7-code",
  },
  zhipu: {
    shape: "openai",
    baseUrl: "https://api.z.ai/api/paas/v4",
    path: "/chat/completions",
    auth: "key",
    defaultModel: "glm-5.3-flash",
  },
  minimax: {
    shape: "anthropic",
    baseUrl: "https://api.minimax.io/anthropic",
    auth: "key",
    defaultModel: "MiniMax-M3",
  },
  "minimax-openai": {
    shape: "openai",
    baseUrl: "https://api.minimax.io/v1",
    auth: "key",
    defaultModel: "MiniMax-M3",
  },

  // ── Popular gateways & cloud providers ──────────────────────────────────
  nvidia: {
    shape: "openai",
    baseUrl: "https://integrate.api.nvidia.com/v1",
    auth: "key",
    defaultModel: "deepseek-ai/deepseek-v4-flash",
  },
  perplexity: {
    shape: "openai",
    baseUrl: "https://api.perplexity.ai",
    auth: "key",
    defaultModel: "sonar",
  },
  deepinfra: {
    shape: "openai",
    baseUrl: "https://api.deepinfra.com/v1/openai",
    path: "/chat/completions",
    auth: "key",
    defaultModel: "MiniMaxAI/MiniMax-M3",
  },
  nebius: {
    shape: "openai",
    baseUrl: "https://api.tokenfactory.nebius.com/v1",
    auth: "key",
    defaultModel: "Qwen/Qwen3.5-397B-A17B",
  },
  novita: {
    shape: "openai",
    baseUrl: "https://api.novita.ai/openai",
    path: "/v1/chat/completions",
    auth: "key",
    defaultModel: "baichuan/baichuan-m2-32b",
  },
  chutes: {
    shape: "openai",
    baseUrl: "https://llm.chutes.ai/v1",
    auth: "key",
    defaultModel: "Qwen/Qwen3.8-27B-TEE",
  },
  siliconflow: {
    shape: "openai",
    baseUrl: "https://api.siliconflow.com/v1",
    auth: "key",
    defaultModel: "Qwen/Qwen3-235B-A22B-Thinking-2507",
  },
  volcengine: {
    shape: "openai",
    baseUrl: "https://ark.cn-beijing.volces.com/api/v3",
    auth: "key",
    defaultModel: "doubao-seed-1-8-251228",
  },
  stepfun: {
    shape: "openai",
    baseUrl: "https://api.stepfun.com/v1",
    auth: "key",
    defaultModel: "step-3.7-flash",
  },
  digitalocean: {
    shape: "openai",
    baseUrl: "https://inference.do-ai.run/v1",
    auth: "key",
    defaultModel: "anthropic-claude-3.7-sonnet",
  },
  crusoe: {
    shape: "openai",
    baseUrl: "https://api.inference.crusoecloud.com/v1",
    auth: "key",
    defaultModel: "Qwen/Qwen3-235B-A22B-Instruct-2507",
  },
  baseten: {
    shape: "openai",
    baseUrl: "https://inference.baseten.co/v1",
    auth: "key",
    defaultModel: "deepseek-ai/DeepSeek-V4.1-Flash",
  },
  huggingface: {
    shape: "openai",
    baseUrl: "https://router.huggingface.co/v1",
    auth: "key",
    defaultModel: "MiniMaxAI/MiniMax-M3",
  },

  // ── Coding plans — Anthropic wire + Bearer (measured family trait) ─────
  zai: {
    shape: "anthropic",
    baseUrl: "https://api.z.ai/api/anthropic",
    auth: "bearer",
    defaultModel: "glm-5.3-flash",
    // Model ids are BARE here — the gateway-prefixed spelling
    // (`z-ai/glm-5.3-flash`) answers 400 [1211] Unknown Model.
    explicitNone: true,
    // GLM reasons past the thinking budget we send. Under the Anthropic
    // adapter's 8,192 default, GLM 5.3 Flash at effort "high" spent the whole
    // turn reasoning (about 31k characters) and returned no text and no tool
    // call. createZaiCodingProvider reads this number too.
    maxTokens: 65_536,
  },
  "zai-openai": {
    shape: "openai",
    baseUrl: "https://api.z.ai/api/paas/v4",
    path: "/chat/completions",
    auth: "key",
    defaultModel: "glm-5.3-flash",
  },
  /**
   * OpenCode Go: one $10/month key across many open models, each with its own
   * monthly dollar limit (5h = 20%, week = 50%). Chain several models as
   * `fallbacks` so a spent one hands over to the next.
   *
   * Measured 2026-09-27 on /chat/completions: a call without
   * `x-opencode-session` is refused. `mimo-v2.6-flash` passes plain text,
   * `reasoning_effort: "none"` and tool calls; `glm-5.3-flash` 400s on a tool
   * without a description and on a `thinking` field.
   *
   * Measured 2026-11-11 with a live key: `mimo-v2.5` is retired (every call
   * answers 410 `ModelDeprecated`), and `mimo-v2.6-flash` ignores a strict
   * json_schema `response_format` and answers with the schema itself, on Go and
   * on OpenRouter. `glm-5.3-flash`, `qwen3.8-flash` and `longcat-2.0` fill the
   * schema in, with an image input too.
   *
   * Go serves four wires on its v2 inference base (`https://opencode.ai/inference/go`),
   * and `routes` picks one from the model id (cc-proxy's table and Go's live
   * catalog): `minimax-m2.7`, `minimax-m3.1-flash` and `minimax-m4` stay on
   * chat completions, while the rest of `minimax-`, `qwen` and `claude-` go to
   * Anthropic /messages (key in `x-api-key`), `gpt-`, `grok-`, `muse-` and
   * `subq-` to /responses, `gemini-` to the Google wire
   * (`/v1beta/models/<id>:streamGenerateContent?alt=sse`), and everything else
   * to chat completions; `grok-4.5` is also pinned to chat completions. Each
   * model in a chain resolves its own route, so one preset serves a chain that
   * crosses wires.
   *
   * Muse Contributor, measured 2026-09-28 on /responses: text, images, strict
   * JSON Schema, parallel tools and tool-result round trips all passed. It
   * requires reasoning (`none` becomes `minimal`) and accepts only automatic
   * tool choice: `none` is sent as no tools and a named tool as that tool alone,
   * while `required`, and a named tool that is the call's only tool, are still
   * sent and refused. Contributor requests may be used to improve Meta products;
   * the workspace must explicitly allow those endpoints.
   *
   * Reasoning effort is spelled per model on chat completions (see
   * `effortParams`): GLM takes only `high` and `max`, DeepSeek V4 and MiMo
   * take graded levels.
   */
  "opencode-go": {
    shape: "openai",
    baseUrl: "https://opencode.ai/inference/go/openai/v1",
    auth: "bearer",
    defaultModel: "deepseek-v4.1-flash",
    sessionHeader: "x-opencode-session",
    routes: [
      {
        // Go's catalog serves these MiniMax ids on chat completions
        // (`minimax-m3.1-flash` only there; `minimax-m4` recommends it) while
        // the rest of the family speaks Anthropic messages. It sits above the
        // `minimax-` route because the first match wins.
        prefixes: ["minimax-m2.7", "minimax-m3.1-flash", "minimax-m4"],
        shape: "openai",
        baseUrl: "https://opencode.ai/inference/go/openai/v1",
      },
      {
        prefixes: ["minimax-", "qwen", "claude-"],
        shape: "anthropic",
        baseUrl: "https://opencode.ai/inference/go/anthropic",
        auth: "key",
      },
      {
        // The one Grok Go serves on chat completions, while 4.6 and 4.7 are on
        // /responses: cc-proxy's catalog pins it there as an override of the
        // family rule. It sits above the `grok-` route because the first match
        // wins.
        prefixes: ["grok-4.5"],
        shape: "openai",
        baseUrl: "https://opencode.ai/inference/go/openai/v1",
      },
      {
        prefixes: ["gpt-", "grok-", "muse-", "subq-"],
        shape: "responses",
        baseUrl: "https://opencode.ai/inference/go/openai/v1",
        path: "/responses",
      },
      {
        prefixes: ["gemini-"],
        shape: "gemini",
        baseUrl: "https://opencode.ai/inference/go/google/v1beta",
        auth: "key",
      },
    ],
    // DeepSeek V4.1 Flash 1214, alone: the next key (a second account) and then a
    // paid gateway take over when its monthly limit is spent, which is the
    // fleet's order. Measured on two Go accounts on 2026-12-17: plain text,
    // automatic and forced tool calls, a tool-result round trip, strict
    // json_schema, json_object, an image input and six parallel calls all
    // answered 200, and `reasoning_effort: "none"` gives 0 reasoning tokens
    // (see `goEffortParams`). On Go it needs the workspace's Global regions
    // privacy setting (a workspace with no saved settings already allows it),
    // and its zero-retention agreement is renewed monthly by OpenCode. A caller
    // that wants the older text models names its own `models`: mimo-v2.6-flash,
    // glm-5.3-flash, qwen3.8-flash and longcat-2.0 passed plain text, a
    // described tool call and json_schema on 2026-09-27, but mimo-v2.6-flash no
    // longer filled a strict json_schema on 2026-11-11 (see above).
    rotation: ["deepseek-v4.1-flash"],
  },
  /**
   * OpenCode Zen: free and pay-as-you-go models on OpenCode's v2 inference base,
   * `https://opencode.ai/inference/openai/v1`. No default model or rotation ships
   * here; pick from the live catalog (`listModels({ preset: "opencode-zen" })`).
   *
   * Zen's free tier (`big-pickle` and every `-free` id) refuses traffic that
   * does not look like the OpenCode CLI: the factory sends the CLI User-Agent,
   * a `ses_` session + project identity rotated every 30 minutes, b3 and
   * traceparent headers, the captured harness preamble ahead of the caller's
   * system text, the full CLI tool manifest ahead of the caller's tools, and a
   * snake_case alias for every caller tool (`run_command` for `terminal` names).
   * Replies are filtered back to the calls the caller can run, and a stale
   * key's 401 retries once with `Bearer public`. Anonymous free access needs
   * Bun's fetch TLS fingerprint; Node and browser fetch are answered 429
   * FreeUsageLimitError.
   *
   * `routes` picks each model's wire from its id: `claude-` and the Qwen
   * `qwen3.8-flash` / `qwen3.7` / `qwen3.6` / `qwen3.5` families on Anthropic
   * `/messages`, `gpt-`, `grok-`, `muse-` and `subq-` on `/responses`, `gemini-`
   * on the Google wire (`/v1beta/models/<id>:streamGenerateContent?alt=sse`),
   * and everything else on `/chat/completions`.
   */
  "opencode-zen": {
    shape: "openai",
    baseUrl: "https://opencode.ai/inference/openai/v1",
    auth: "bearer",
    sessionHeader: "x-opencode-session",
    routes: [
      {
        prefixes: ["claude-", "qwen3.8-flash", "qwen3.7", "qwen3.6", "qwen3.5"],
        shape: "anthropic",
        baseUrl: "https://opencode.ai/inference/anthropic",
        auth: "key",
      },
      {
        prefixes: ["gpt-", "grok-", "muse-", "subq-"],
        shape: "responses",
        baseUrl: "https://opencode.ai/inference/openai/v1",
        path: "/responses",
      },
      {
        prefixes: ["gemini-"],
        shape: "gemini",
        baseUrl: "https://opencode.ai/inference/google/v1beta",
        auth: "key",
      },
    ],
  },
  kimi: {
    shape: "anthropic",
    baseUrl: "https://api.kimi.ai/coding",
    auth: "bearer",
    defaultModel: "kimi-for-coding",
  },
  "kimi-openai": {
    shape: "openai",
    baseUrl: "https://api.moonshot.ai/v1",
    auth: "key",
    defaultModel: "kimi-k2.7-code",
  },
  /** Alibaba's DashScope coding plan, OpenAI-compatible per its registry. */
  "alibaba-coding-plan": {
    shape: "openai",
    baseUrl: "https://coding-intl.dashscope.aliyuncs.com/v1",
    auth: "bearer",
    defaultModel: "qwen3.5-plus",
  },
  /** QwenCloud's token plan on the Anthropic wire (measured by tabrunner). */
  qwen: {
    shape: "anthropic",
    baseUrl: "https://token-plan.ap-southeast-1.maas.aliyuncs.com/apps/anthropic",
    auth: "bearer",
    defaultModel: "qwen3.8-max",
  },
  /** QwenCloud's token plan on an OpenAI-compatible endpoint. */
  "qwen-token-plan-openai": {
    shape: "openai",
    baseUrl: "https://token-plan.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1",
    auth: "bearer",
    defaultModel: "qwen3.8-max",
  },
  /** Alibaba DashScope Platform API, with a standard pay-as-you-go API key. */
  alibaba: {
    shape: "openai",
    baseUrl: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
    auth: "bearer",
    defaultModel: "qwen-max",
  },
  /** Alias for alibaba (DashScope platform API). */
  "qwen-api": {
    shape: "openai",
    baseUrl: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
    auth: "bearer",
    defaultModel: "qwen-max",
  },

  // ── Local runtimes ──────────────────────────────────────────────────────
  ollama: {
    shape: "openai",
    baseUrl: "http://localhost:11434/v1",
    auth: "bearer",
  },
  lmstudio: {
    shape: "openai",
    baseUrl: "http://127.0.0.1:1234/v1",
    auth: "bearer",
  },
  vllm: {
    shape: "openai",
    baseUrl: "http://localhost:8000/v1",
    auth: "bearer",
  },

  // ── OAuth — sign in with `@providerkit/core/auth`, hand over the token ──
  claude: {
    shape: "anthropic",
    baseUrl: "https://api.anthropic.com",
    auth: "oauth",
    defaultModel: "claude-sonnet-5",
    // The beta flag is what switches the API into OAuth-token mode (measured
    // by tabrunner's Claude plan sign-in).
    headers: { "anthropic-beta": "claude-code-20250219,oauth-2025-04-20" },
  },
  /**
   * The Codex backend behind a ChatGPT sign-in, on the Responses wire. Call
   * `listChatGPTModels` (or `listModels({ preset: "chatgpt", ... })`) to read
   * the account's live model catalog.
   *
   * The endpoint is `/backend-api/codex/responses`, with no version segment.
   * Without the `path` the adapter appends `/v1/responses`, the POST 404s, and
   * a 404 classifies as "model": every call failed telling the user their
   * model id was wrong. `session-id` is the header the official Codex client
   * sends; the backend keys its prompt cache on it (cc-proxy, in daily use
   * against this backend, 2026-09).
   */
  chatgpt: {
    shape: "responses",
    baseUrl: "https://chatgpt.com/backend-api/codex",
    path: "/responses",
    sessionHeader: "session-id",
    auth: "oauth",
    defaultModel: "gpt-6-sol",
    replayReasoning: true,
  },
  /**
   * A Grok subscription (SuperGrok, X Premium), on the backend the Grok CLI
   * talks to, using the Responses wire. Distinct from `xai`, which is the keyed API and
   * bills per token.
   *
   * The two `x-…` headers are what switch the backend into CLI-token mode;
   * without them the subscription token is refused. The version header is the
   * Grok CLI release cc-proxy sends by default (2026-09); pass your own in
   * `headers` when the backend starts asking for a newer one. Tool calls on
   * this backend are keyed by `call_id` alone, which the adapter follows.
   */
  grok: {
    shape: "responses",
    baseUrl: "https://cli-chat-proxy.grok.com/v1",
    path: "/responses",
    auth: "oauth",
    defaultModel: "grok-4.7",
    headers: {
      "x-xai-token-auth": "xai-grok-cli",
      "x-grok-client-identifier": "grok-shell",
      "x-grok-client-version": "0.2.93",
    },
    // Measured by cc-proxy on 2026-07-20: an 8x8 image fails the whole request,
    // 32x32 passes. Too small, over 5 MB decoded, WebP (its size can't be read)
    // or older than the last four: each becomes a note instead.
    imageLimits: { minSide: 8, minArea: 512, maxDecodedBytes: 5 * 1024 * 1024, maxImages: 4 },
  },
  /** Kimi's coding endpoint reached with a subscription token instead of a
   *  key. Kimi bills the two separately. */
  "kimi-plan": {
    shape: "anthropic",
    baseUrl: "https://api.kimi.ai/coding",
    auth: "oauth",
    defaultModel: "kimi-for-coding",
  },
  /**
   * GitHub Copilot, on an individual seat's host. Other plans have their own
   * host, which the sign-in returns as `credential.baseUrl`: pass it as
   * `baseUrl`. Copilot serves chat at `/chat/completions` with no `/v1`, and the
   * default path would have added one and 404'd.
   *
   * The headers are the ones its gate checks on every call. Pass
   * `copilotHeaders(appName, "user")` from `@providerkit/core/auth` in
   * `headers` to name your app in `Editor-Version`. `X-Initiator` is set per
   * call, because it decides what Copilot bills.
   */
  "github-copilot": {
    shape: "openai",
    baseUrl: "https://api.individual.githubcopilot.com",
    path: "/chat/completions",
    auth: "oauth",
    defaultModel: "gpt-5.6-sol",
    headers: {
      "Copilot-Integration-Id": "vscode-chat",
      "Editor-Version": "providerkit",
      "Editor-Plugin-Version": "providerkit",
      "X-GitHub-Api-Version": "2026-06-01",
      "Openai-Intent": "conversation-edits",
      "Copilot-Vision-Request": "true",
    },
    initiatorHeader: true,
  },
  /**
   * Google Antigravity (Cloud Code Assist) OAuth, matching cc-proxy's
   * `antigravity` provider. Sign in with `createAuthFlow("antigravity", host)`
   * from `@providerkit/core/auth`, which discovers the Cloud Code Assist
   * `projectId` and stores it on the credential; `withToken` and `createRegistry`
   * forward it automatically. Query `listAntigravityModels` (or
   * `listModels({ preset: "antigravity", ... })`) for the account's live wire
   * model ids instead of passing a hardcoded name.
   */
  antigravity: {
    shape: "gemini",
    baseUrl: "https://daily-cloudcode-pa.googleapis.com",
    path: "/v1internal:streamGenerateContent?alt=sse",
    auth: "oauth",
  },
} as const satisfies Record<string, ProviderPreset>;

export type ProviderPresetId = keyof typeof PROVIDER_PRESETS;

/** Every valid preset id. The factory's unknown-id error lists these. */
export const PRESET_IDS = Object.keys(PROVIDER_PRESETS) as ProviderPresetId[];

/** The presets that can speak, for a screen that offers exactly those. */
export const SPEECH_PRESET_IDS = PRESET_IDS.filter((id) => "speech" in PROVIDER_PRESETS[id]);

/** The presets that can transcribe, for a screen that offers exactly those. */
export const TRANSCRIPTION_PRESET_IDS = PRESET_IDS.filter(
  (id) => "transcription" in PROVIDER_PRESETS[id],
);
