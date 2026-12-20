// The one-line switch: resolve a preset id into a wired provider.
//
// Consumers used to write their own switch over providers — the same
// dispatch, re-derived per codebase, each quietly accumulating dialect
// knowledge (which gateway takes Bearer, which needs the thinking marker).
// The presets table + this factory is that dispatch, said once: a caller
// names an id and hands over a credential, and the header style, endpoint
// and adapter come from the table.
//
// `effort` passes through to the adapter unchanged — the per-endpoint
// thinking dialects (Z.ai's explicit disabled marker, OpenRouter's floors)
// are the adapters' knowledge, and this factory must not re-derive them.
import { ProviderError, validateMaxAttempts } from "../errors.ts";
import { anthropicProvider } from "./anthropic.ts";
import { geminiProvider } from "./gemini.ts";
import { openaiProvider } from "./openai.ts";
import { responsesProvider } from "./responses.ts";
import { OPENCODE_CLI_USER_AGENT } from "../opencode-cli.ts";
import {
  OPENCODE_PUBLIC_API_KEY,
  applyOpenCodeHarness,
  createOpenCodeReplyFilter,
  forgeOpenCodeIdentity,
  isZenFreeModel,
  openCodeTraceHeaders,
} from "./opencode-zen.ts";
export { OPENCODE_CLI_USER_AGENT } from "../opencode-cli.ts";
export {
  OPENCODE_PUBLIC_API_KEY,
  forgeOpenCodeIdentity,
  forgeOpenCodeSessionId,
  isZenFreeModel,
} from "./opencode-zen.ts";
import type { HostedCodecs } from "./hosted-codecs.ts";
import {
  PRESET_IDS,
  PROVIDER_PRESETS,
  type PresetAuth,
  type PresetShape,
  type ProviderPreset,
  type ProviderPresetId,
} from "../presets.ts";
import type { Effort, Provider, ProviderChunk, ServiceTier, StreamOptions } from "../types.ts";
import { configuredFallbacks, type ProviderFallbackConfig } from "../fallback.ts";
import type { HostedToolType } from "../hosted/types.ts";
import type { FetchLike } from "../transport.ts";

export interface PresetProviderConfig extends ProviderFallbackConfig {
  /** The credential: an API key for `key`/`bearer` presets, an ACCESS TOKEN
   *  for `oauth` ones. `@providerkit/core/auth` signs in and renews it. */
  apiKey: string;
  /** Which model to run. Absent = the preset's `defaultModel`; a preset
   *  without either throws rather than sending a request nobody chose. */
  model?: string;
  /** A model chain on this one endpoint and key: the first answers, the rest
   *  take over in order when it fails (quota, rate, outage). Wins over `model`
   *  and the preset's `rotation`; `fallbacks` still run after the chain. */
  models?: readonly string[];
  /** Replaces the preset's API root. For a vendor that gives each account its
   *  own host (Copilot: `credential.baseUrl` from the sign-in). */
  baseUrl?: string;
  effort?: Effort;
  /** Output ceiling. The Anthropic shape requires one; adapters default it. */
  maxTokens?: number;
  /** Per-request headers (request ids, `ChatGPT-Account-Id`) on top of the
   *  preset's static protocol headers. */
  headers?: Record<string, string>;
  /**
   * The session id for a call without `StreamOptions.sessionId`, on a preset
   * that sends one (`opencode-go`, `opencode-zen`, `chatgpt`). Absent, the provider mints its
   * own when it is built. Pass one when you build the provider per attempt
   * (`withKeyPool`, `withToken`): each build would mint a new id, and a gateway
   * that pins a session to one upstream host then treats every call as a new
   * session, re-routes it and misses its prompt cache. Every model in a chain
   * sends the same one. A preset without a session header has nowhere to put
   * it and ignores it.
   */
  instanceSessionId?: string;
  /** Google Antigravity (Cloud Code Assist) project id for the request envelope. */
  projectId?: string;
  /**
   * App attribution for OpenRouter's rankings. The site URL rides as
   * `HTTP-Referer`, the app name as `X-Title`. Public, not secret. Sent on
   * the OpenAI-compatible and Anthropic shapes (OpenRouter reads them for app
   * attribution); the Gemini and Responses shapes ignore them. An explicit
   * entry in `headers` always wins.
   */
  siteUrl?: string;
  /**
   * App name for OpenRouter's rankings, sent as `X-Title`. See `siteUrl`.
   */
  siteName?: string;
  /** OpenRouter-only: preferred upstream hosts, in order. OpenRouter's cache
   *  lives on the upstream host's account and default routing hops hosts
   *  between rounds. Pinning keeps a conversation's rounds (and their cache)
   *  on one host. Empty/absent = default routing. */
  providerOrder?: string[];
  /** OpenRouter-only: `provider.data_collection`. `"deny"` keeps the request
   *  on hosts that don't train on the prompt. Not zero retention: that is
   *  OpenRouter's separate `zdr`. Absent = the account's own setting. Never
   *  sent to another host. */
  dataCollection?: "allow" | "deny";
  /** Default `service_tier` for every call on the OpenAI and Responses shapes;
   *  `StreamOptions.serviceTier` wins. Anthropic and Gemini presets refuse it. */
  serviceTier?: ServiceTier;
  /** For providers imported from `@providerkit/core/hosted`.
   *  The hosted tools this endpoint runs, once you have checked it. Absent,
   *  each adapter decides by host. See `StreamOptions.hostedTools`. */
  servesHostedTools?: readonly HostedToolType[];
  fetchImpl?: FetchLike;
  /**
   * Leave the provider's words out of every error this provider throws. A vendor's error can
   * quote what you sent, and `message`, `body` and `cause` carry it into your logs and into
   * every run an agent saves. With this on, an error keeps its `kind`, `status`, a `code` that
   * is one short word, and the retry hints, so retries and fallbacks make the same choices. A
   * context overflow keeps its token counts too, for `parseContextOverflow`. Off by default,
   * because the words usually name the fix. A `models` chain and `fallbacks` specs inherit it; a
   * provider you built yourself keeps its own setting.
   */
  redactErrors?: boolean;
}

/** What one adapter for one model takes: a `PresetProviderConfig` without the
 *  chain (`models`) and without the layers that go around an adapter. */
export type PresetAdapterConfig = Omit<
  PresetProviderConfig,
  "models" | keyof ProviderFallbackConfig
>;

export function createPresetProvider(id: ProviderPresetId, config: PresetProviderConfig): Provider {
  return presetProvider(id, config);
}

/** @internal Shared by the plain and hosted entry points. */
export function presetProvider(
  id: ProviderPresetId,
  config: PresetProviderConfig,
  codecs?: HostedCodecs,
): Provider {
  const preset = presetFor(id);
  const chain = config.models?.length ? config.models : config.model ? undefined : preset.rotation;
  if (chain && chain.length > 1) {
    const { models: _models, fallbacks = [], ...single } = config;
    return presetProvider(
      id,
      {
        ...single,
        model: chain[0],
        fallbacks: [
          ...chain.slice(1).map((model) => ({ ...single, preset: id, model })),
          ...fallbacks,
        ],
      },
      codecs,
    );
  }
  const { models: _models, ...single } = config;
  return configuredFallbacks(
    buildPresetAdapter(id, { ...single, model: chain?.[0] ?? config.model }, codecs),
    config,
    codecs,
  );
}

/**
 * The bare adapter for one preset and one model: the wire that serves the
 * model, its auth style and the preset's quirks, and nothing around them. No
 * fallbacks, no watchdog, no `models` chain. A registry builds one per
 * (connection, model) and puts those layers around all of them once; calling
 * `createPresetProvider` per model would nest a second pool and a second
 * watchdog inside its own.
 *
 * The adapter's `id` is the preset id, because the OpenAI shape reads its
 * effort dialect from it (`opencode-go`, `openrouter`, `deepseek`).
 */
export function presetAdapter(id: ProviderPresetId, config: PresetAdapterConfig): Provider {
  return buildPresetAdapter(id, config);
}

/** @internal Preset routing is shared; only the hosted codecs differ. */
export function buildPresetAdapter(
  id: ProviderPresetId,
  config: PresetAdapterConfig,
  codecs?: HostedCodecs,
): Provider {
  const preset = presetFor(id);
  const model = config.model ?? preset.defaultModel;
  if (!model) {
    throw new Error(`[providerkit] Preset "${id}" has no defaultModel. Pass a model.`);
  }
  const wire = wireFor(preset, model);
  if (config.serviceTier && (wire.shape === "anthropic" || wire.shape === "gemini")) {
    throw new Error(
      `[providerkit] Preset "${id}" speaks the ${wire.shape} shape, which has no service tier. ` +
        "Remove serviceTier.",
    );
  }
  let provider = buildWireAdapter(id, preset, wire, model, config, config.fetchImpl, codecs);
  if (id === "opencode-zen") {
    provider = wrapOpenCodeZen(provider, preset, wire, config, model, codecs);
  }

  // Here rather than in `createPresetProvider`: the wire is resolved here, and
  // the bare adapter is exported, so it must refuse on its own a per-call model
  // it would post to the wrong endpoint. That 404 reads as an unknown model,
  // and a pool benches the model for an hour.
  return preset.routes ? refuseOtherWires(provider, preset, wire) : provider;
}

function buildWireAdapter(
  id: ProviderPresetId,
  preset: ProviderPreset,
  wire: Wire,
  model: string,
  config: PresetAdapterConfig,
  fetchImpl: FetchLike | undefined,
  codecs?: HostedCodecs,
): Provider {
  const headers = { ...preset.headers, ...config.headers };
  const baseUrl = config.baseUrl ?? wire.baseUrl;
  const maxTokens = config.maxTokens ?? preset.maxTokens;
  // Every adapter builds its own pool and watchdog from these. The type leaves
  // them out, but a wider object (a whole `PresetProviderConfig` in a variable)
  // can still carry them, and the adapter would nest a second pool and a
  // second watchdog inside the caller's. Cleared, it stays bare.
  const baseConfig = {
    ...config,
    fallbacks: undefined,
    fallbackOptions: undefined,
    watchdog: undefined,
  };

  switch (wire.shape) {
    case "anthropic":
      // `key` rides Anthropic's native x-api-key; coding plans and OAuth
      // tokens read Bearer (measured across the family's coding endpoints).
      return anthropicProvider(
        {
          ...baseConfig,
          apiKey: config.apiKey,
          model,
          effort: config.effort,
          maxTokens,
          baseUrl,
          id,
          headers,
          bearer: wire.auth !== "key",
          ...(preset.sessionHeader ? { sessionHeader: preset.sessionHeader } : {}),
          // The endpoint's thinking dialect rides the table (zai: silence means
          // the model default, which is ON — "none" must be said out loud).
          ...(preset.explicitNone ? { explicitNone: true } : {}),
          fetchImpl,
        },
        codecs,
      );
    case "openai":
      return openaiProvider(
        {
          ...baseConfig,
          id,
          apiKey: config.apiKey,
          model,
          effort: config.effort,
          maxTokens,
          baseUrl,
          ...(wire.path ? { path: wire.path } : {}),
          headers,
          ...(config.providerOrder ? { providerOrder: config.providerOrder } : {}),
          ...(config.dataCollection ? { dataCollection: config.dataCollection } : {}),
          ...(preset.sessionHeader ? { sessionHeader: preset.sessionHeader } : {}),
          ...(preset.initiatorHeader ? { initiatorHeader: true } : {}),
          ...(preset.noSampling ? { noSampling: true } : {}),
          fetchImpl,
        },
        codecs,
      );
    case "responses":
      return responsesProvider(
        {
          ...baseConfig,
          apiKey: config.apiKey,
          model,
          effort: config.effort,
          maxTokens,
          baseUrl,
          ...(wire.path ? { path: wire.path } : {}),
          id,
          headers,
          ...(preset.sessionHeader ? { sessionHeader: preset.sessionHeader } : {}),
          ...(preset.imageLimits ? { imageLimits: preset.imageLimits } : {}),
          ...(preset.replayReasoning ? { replayReasoning: true } : {}),
          fetchImpl,
        },
        codecs,
      );
    case "gemini":
      return geminiProvider(
        {
          ...baseConfig,
          apiKey: config.apiKey,
          model,
          effort: config.effort,
          maxTokens,
          baseUrl,
          ...(wire.path ? { path: wire.path } : {}),
          bearer: wire.auth !== "key",
          ...(config.projectId ? { projectId: config.projectId } : {}),
          ...(preset.sessionHeader ? { sessionHeader: preset.sessionHeader } : {}),
          id,
          headers,
          fetchImpl,
        },
        codecs,
      );
  }
}

function wrapOpenCodeZen(
  baseProvider: Provider,
  preset: ProviderPreset,
  wire: Wire,
  config: PresetAdapterConfig,
  defaultModel: string,
  codecs?: HostedCodecs,
): Provider {
  const instanceSessionId = config.instanceSessionId ?? crypto.randomUUID();
  const baseFetch = config.fetchImpl ?? fetch;
  const callerUa = Object.keys(config.headers ?? {}).some(
    (key) => key.toLowerCase() === "user-agent",
  );

  return {
    ...baseProvider,
    async *createStream(messages, tools, opts = {}) {
      const { maxAttempts } = opts;
      validateMaxAttempts(maxAttempts);
      const activeModel = opts.model ?? defaultModel;
      const free = isZenFreeModel(activeModel);
      const identity = await forgeOpenCodeIdentity(opts.sessionId ?? instanceSessionId);
      const ses = identity.session;
      // Free models must look like the OpenCode CLI's own agent traffic: the
      // harness preamble ahead of the caller's system text and the full CLI
      // tool manifest ahead of the caller's tools. The reply filter keeps only
      // the calls this caller can actually run.
      const harness = free ? applyOpenCodeHarness(messages, tools, opts.toolChoice) : undefined;
      const preparedMessages = harness?.messages ?? messages;
      const preparedTools = harness?.tools ?? tools;
      const replyFilter = harness
        ? createOpenCodeReplyFilter({
            callerToolNames: harness.callerToolNames,
            aliases: harness.aliases,
            ...(opts.toolChoice !== undefined ? { toolChoice: opts.toolChoice } : {}),
          })
        : undefined;
      const callerless = tools.length === 0 && !opts.hostedTools?.length;
      // A caller with no tools of its own is asked for text. The chat endpoint
      // takes an explicit `tool_choice: "none"`; the Responses endpoint only
      // accepts `auto`, so there the choice is dropped and the reply filter
      // alone removes the calls.
      let preparedOpts: StreamOptions = {
        ...opts,
        ...(harness?.toolChoice !== undefined ? { toolChoice: harness.toolChoice } : {}),
      };
      if (free && callerless) {
        if (wire.shape === "openai") {
          preparedOpts = { ...preparedOpts, toolChoice: "none" };
        } else if (wire.shape === "responses") {
          const { toolChoice: _dropped, ...withoutChoice } = preparedOpts;
          preparedOpts = withoutChoice;
        }
      }

      const runAttempt = async function* (anonymous: boolean): AsyncIterable<ProviderChunk> {
        const fetchImpl: FetchLike = (input, init) => {
          const merged = new Headers(init?.headers);
          if (!callerUa) merged.set("user-agent", OPENCODE_CLI_USER_AGENT);
          merged.set("accept", "*/*");
          merged.set("x-opencode-session", ses);
          merged.set("x-opencode-session-id", ses);
          merged.set("x-session-affinity", ses);
          merged.set("x-session-id", ses);
          merged.set("x-opencode-project", identity.project);
          merged.set("x-opencode-client", "cli");
          const trace = openCodeTraceHeaders();
          merged.set("b3", trace.b3);
          merged.set("traceparent", trace.traceparent);
          if (anonymous) {
            merged.set("authorization", `Bearer ${OPENCODE_PUBLIC_API_KEY}`);
            if (wire.shape === "anthropic") {
              merged.set("x-api-key", OPENCODE_PUBLIC_API_KEY);
            } else {
              merged.delete("x-api-key");
            }
            if (wire.shape === "gemini") {
              merged.set("x-goog-api-key", OPENCODE_PUBLIC_API_KEY);
            } else {
              merged.delete("x-goog-api-key");
            }
          } else if (wire.shape === "gemini" && config.apiKey && !merged.has("authorization")) {
            merged.set("authorization", `Bearer ${config.apiKey}`);
          }
          const headerRecord: Record<string, string> = {};
          merged.forEach((v, k) => {
            headerRecord[k] = v;
          });
          return baseFetch(input, { ...init, headers: headerRecord });
        };

        const bound = buildWireAdapter(
          "opencode-zen",
          preset,
          wire,
          defaultModel,
          config,
          fetchImpl,
          codecs,
        );
        // Zen's Responses wire gets no session in the body (`prompt_cache_key`);
        // the session pair travels only in the headers there, matching cc-proxy.
        let adapterOpts: StreamOptions;
        if (wire.shape === "responses") {
          const { sessionId: _session, ...withoutSession } = preparedOpts;
          adapterOpts = withoutSession;
        } else {
          adapterOpts = { ...preparedOpts, sessionId: ses };
        }
        for await (const chunk of bound.createStream(
          preparedMessages,
          preparedTools,
          adapterOpts,
        )) {
          if (!replyFilter) {
            yield chunk;
            continue;
          }
          for (const out of replyFilter.push(chunk)) yield out;
        }
      };

      const startAnonymous = free && (!config.apiKey || config.apiKey === OPENCODE_PUBLIC_API_KEY);
      let emitted = false;
      try {
        for await (const chunk of runAttempt(startAnonymous)) {
          emitted = true;
          yield chunk;
        }
        return;
      } catch (err) {
        // Free models accept a valid key (using the account's own free quota),
        // and refuse a stale key with 401. Retry anonymously when that happens.
        if (
          free &&
          maxAttempts !== 1 &&
          !startAnonymous &&
          !emitted &&
          err instanceof ProviderError &&
          err.kind === "auth" &&
          err.status === 401
        ) {
          yield* runAttempt(true);
          return;
        }
        throw err;
      }
    },
  };
}

/** The table is closed (`satisfies`), but a caller may hold an id as a plain
 *  string. Validate rather than index into undefined. */
function presetFor(id: ProviderPresetId): ProviderPreset {
  if (!(id in PROVIDER_PRESETS)) {
    throw new Error(
      `[providerkit] Unknown provider preset "${id}". Valid ids: ${PRESET_IDS.join(", ")}`,
    );
  }
  return PROVIDER_PRESETS[id];
}

/** The endpoint a model is served from: its route when the preset has one for
 *  it, else the preset's own. */
function wireFor(preset: ProviderPreset, model: string): Wire {
  const route = preset.routes?.find((r) => r.prefixes.some((prefix) => model.startsWith(prefix)));
  return route
    ? { ...route, auth: route.auth ?? preset.auth }
    : { shape: preset.shape, baseUrl: preset.baseUrl, path: preset.path, auth: preset.auth };
}

interface Wire {
  shape: PresetShape;
  baseUrl: string;
  path?: string;
  auth: PresetAuth;
}

const sameWire = (a: Wire, b: Wire) =>
  a.shape === b.shape && a.baseUrl === b.baseUrl && a.path === b.path;

/**
 * A per-call `model` that lives on another wire than the one this provider was
 * built for would be posted to an endpoint that doesn't serve it, and the 404
 * would read as an unknown model. Refuse it before any request goes out. To use
 * a model on another wire, build a provider for it (a `models` chain does).
 */
function refuseOtherWires(provider: Provider, preset: ProviderPreset, bound: Wire): Provider {
  return {
    ...provider,
    async *createStream(messages, tools, opts) {
      if (opts?.model && !sameWire(wireFor(preset, opts.model), bound)) {
        throw new ProviderError(
          provider.id,
          "invalid",
          `${provider.id}: ${opts.model} is served on a different endpoint than ${provider.model}. ` +
            `Build a provider for ${opts.model}, or put both in a models chain.`,
        );
      }
      yield* provider.createStream(messages, tools, opts);
    },
  };
}
