// Live model discovery across presets and custom endpoints.
// Never falls back to static model ids: an endpoint that refuses or returns
// malformed data throws a ProviderError so callers handle it explicitly.
import { classifyHttp, ProviderError } from "./errors.ts";
import {
  PRESET_IDS,
  PROVIDER_PRESETS,
  type PresetAuth,
  type PresetShape,
  type ProviderPreset,
  type ProviderPresetId,
} from "./presets.ts";
import { apiUrl, versionedPath, type FetchLike } from "./transport.ts";
import type { Effort } from "./types.ts";
import { listAntigravityModels } from "./auth/antigravity-models.ts";
import { listChatGPTModels } from "./auth/chatgpt-models.ts";
import { asRecord, authFetch, num, str, webUrl } from "./auth/oauth.ts";
import { OPENCODE_CLI_USER_AGENT } from "./opencode-cli.ts";

/** One live model entry returned by a provider's catalog endpoint. */
export interface ListedModel {
  id: string;
  /** Human label volunteered by the provider (Anthropic `display_name`, OpenRouter `name`, Gemini `displayName`). */
  name?: string;
  /** Creation time in epoch ms, when the provider reports `created` or `created_at`. */
  created?: number;
  /** Context window in tokens, when the provider reports one. */
  contextLength?: number;
  /** Reasoning effort levels this model accepts (ChatGPT Codex). */
  reasoningEfforts?: Effort[];
  /** Display order hint (ChatGPT Codex, ascending). */
  priority?: number;
}

/** Which models to keep from mixed catalogs (OpenAI, OpenRouter, Gemini). */
export type ModelModality = "chat" | "speech" | "all";

export interface ListModelsConfig {
  /** A shipped preset id (`"openai"`, `"anthropic"`, `"google"`, `"claude"`, `"chatgpt"`, `"antigravity"`, `"github-copilot"`, `"ollama"`, ...). Omit for a custom endpoint. */
  preset?: ProviderPresetId;
  /** Wire dialect when `preset` is omitted (defaults to `"openai"`). */
  shape?: PresetShape;
  /** Overrides the preset's API root (e.g. local server address, Copilot's per-plan host, or a custom endpoint). */
  baseUrl?: string;
  /** API key or OAuth access token. Optional for local servers and anonymous endpoints. */
  apiKey?: string;
  /** How `apiKey` rides when `preset` is omitted (defaults to `"key"` for anthropic/gemini, `"bearer"` otherwise). */
  auth?: PresetAuth;
  /** Extra headers merged on top of preset headers (caller wins). */
  headers?: Record<string, string>;
  /** ChatGPT only: `ChatGPT-Account-Id` header. */
  chatgptAccountId?: string;
  /** Google Antigravity only: Cloud Code Assist project id. */
  projectId?: string;
  /** Filter mixed catalogs to chat models (default), speech models, or keep every entry (`"all"`). */
  modality?: ModelModality;
  /** Request deadline per HTTP page in ms (default 15,000). */
  timeoutMs?: number;
  signal?: AbortSignal;
  fetchImpl?: FetchLike;
}

const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_PAGES = 20;
const ANTHROPIC_VERSION = "2023-06-01";

// ponytail: name heuristic for mixed OpenAI/Gemini catalogs (embeddings, TTS, image,
// audio, live, video, robotics, decision models). Ceiling: a chat model with an unlucky
// id is hidden under `modality: "chat"`; callers can pass `modality: "all"` or type it.
const NON_CHAT_PATTERN =
  /embed|whisper|tts|dall-e|image|imagen|moderation|realtime|audio|transcrib|search-preview|-live|veo|robot|research|computer-use|customtools|\bjev\b|\baqa\b|\bbison\b|\bgecko\b/i;
const SPEECH_PATTERN = /(?:^|[-_/])tts(?:$|[-_/])/i;

/**
 * Fetch the live model list from a provider's API.
 *
 * Covers every wire shape: ChatGPT Codex (`GET /models`), Google Antigravity
 * (`POST /v1internal:fetchAvailableModels`), Anthropic & Claude OAuth (`GET /v1/models`),
 * native Gemini (`GET /v1beta/models`), GitHub Copilot (`GET /models` with policy filter),
 * and every OpenAI-compatible hosted or local endpoint (`GET /v1/models` or `/models`).
 */
export async function listModels(config: ListModelsConfig): Promise<ListedModel[]> {
  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const preset = config.preset !== undefined ? resolvePreset(config.preset) : undefined;
  const providerId = config.preset ?? config.shape ?? "openai";

  if (config.preset === "chatgpt") {
    return listChatGPTModels(
      {
        accessToken: config.apiKey ?? "",
        ...(config.chatgptAccountId ? { chatgptAccountId: config.chatgptAccountId } : {}),
      },
      {
        ...(config.baseUrl !== undefined ? { baseUrl: config.baseUrl } : {}),
        timeoutMs,
        ...(config.signal ? { signal: config.signal } : {}),
        ...(config.fetchImpl ? { fetchImpl: config.fetchImpl } : {}),
      },
    );
  }

  if (config.preset === "antigravity") {
    return listAntigravityModels(
      {
        accessToken: config.apiKey ?? "",
        ...(config.projectId ? { projectId: config.projectId } : {}),
      },
      {
        ...(config.baseUrl !== undefined ? { baseUrl: config.baseUrl } : {}),
        timeoutMs,
        ...(config.signal ? { signal: config.signal } : {}),
        ...(config.fetchImpl ? { fetchImpl: config.fetchImpl } : {}),
      },
    );
  }

  const shape: PresetShape = config.shape ?? preset?.shape ?? "openai";
  const rawBase = config.baseUrl ?? preset?.baseUrl;
  const baseUrl = webUrl(rawBase);
  if (!baseUrl) {
    throw new TypeError(`[providerkit] listModels needs an http(s) baseUrl for "${providerId}".`);
  }
  const auth: PresetAuth =
    config.auth ?? preset?.auth ?? (shape === "anthropic" || shape === "gemini" ? "key" : "bearer");
  const modality: ModelModality = config.modality ?? "chat";
  const fetchOpts = {
    timeoutMs,
    ...(config.fetchImpl ? { fetchImpl: config.fetchImpl } : {}),
  };
  // Zen's catalog reads the OpenCode CLI identity, like its chat traffic.
  const presetHeaders =
    config.preset === "opencode-zen"
      ? { "user-agent": OPENCODE_CLI_USER_AGENT, ...preset?.headers }
      : preset?.headers;
  const headers = { ...presetHeaders, ...config.headers };

  if (shape === "anthropic") {
    return listAnthropicModels({
      providerId,
      baseUrl,
      auth,
      apiKey: config.apiKey,
      headers,
      signal: config.signal,
      fetchOpts,
    });
  }

  if (shape === "gemini") {
    return listGeminiModels({
      providerId,
      baseUrl,
      auth,
      apiKey: config.apiKey,
      headers,
      modality,
      signal: config.signal,
      fetchOpts,
    });
  }

  return listOpenAIModels({
    providerId,
    presetId: config.preset,
    preset,
    baseUrl,
    apiKey: config.apiKey,
    headers,
    modality,
    signal: config.signal,
    fetchOpts,
  });
}

function resolvePreset(id: ProviderPresetId): ProviderPreset {
  if (!(id in PROVIDER_PRESETS)) {
    throw new Error(
      `[providerkit] Unknown provider preset "${id}". Valid ids: ${PRESET_IDS.join(", ")}`,
    );
  }
  return PROVIDER_PRESETS[id];
}

interface FetchCtx {
  providerId: string;
  baseUrl: string;
  apiKey: string | undefined;
  headers: Record<string, string>;
  signal: AbortSignal | undefined;
  fetchOpts: { timeoutMs: number; fetchImpl?: FetchLike };
}

async function fetchJson(
  ctx: FetchCtx,
  url: string,
  headers: Record<string, string>,
): Promise<unknown> {
  const response = await authFetch(ctx.fetchOpts, url, {
    method: "GET",
    redirect: "error",
    signal: ctx.signal,
    headers: { Accept: "application/json", ...headers },
  });
  const text = await response.text();
  if (!response.ok) {
    throw new ProviderError(
      ctx.providerId,
      classifyHttp(response.status, text),
      `${ctx.providerId} refused the model list request (HTTP ${response.status}).`,
      { status: response.status, body: text.slice(0, 2_000) },
    );
  }
  try {
    return JSON.parse(text);
  } catch {
    throw invalidCatalog(ctx.providerId);
  }
}

async function listAnthropicModels(ctx: FetchCtx & { auth: PresetAuth }): Promise<ListedModel[]> {
  const authHeader: Record<string, string> = ctx.apiKey
    ? ctx.auth === "key"
      ? { "x-api-key": ctx.apiKey }
      : { Authorization: `Bearer ${ctx.apiKey}` }
    : {};
  const headers: Record<string, string> = {
    "anthropic-version": ANTHROPIC_VERSION,
    ...authHeader,
    ...ctx.headers,
  };
  const endpoint = apiUrl(ctx.baseUrl, versionedPath(ctx.baseUrl, "/models"));
  const out: ListedModel[] = [];
  const seenIds = new Set<string>();
  const seenCursors = new Set<string>();
  let afterId: string | undefined;

  for (let page = 0; page < MAX_PAGES; page++) {
    const url = new URL(endpoint);
    url.searchParams.set("limit", "1000");
    if (afterId) url.searchParams.set("after_id", afterId);
    const body = asRecord(await fetchJson(ctx, url.href, headers));
    if (!Array.isArray(body.data)) throw invalidCatalog(ctx.providerId);
    const before = out.length;
    for (const raw of body.data) {
      const entry = asRecord(raw);
      const id = str(entry.id)?.trim();
      if (!id || seenIds.has(id)) continue;
      seenIds.add(id);
      const name = parseName(entry, id);
      const created = parseCreated(entry);
      const contextLength = parseContextLength(entry);
      out.push({
        id,
        ...(name ? { name } : {}),
        ...(created !== undefined ? { created } : {}),
        ...(contextLength !== undefined ? { contextLength } : {}),
      });
    }
    const next = body.has_more === true ? str(body.last_id) : undefined;
    if (!next || seenCursors.has(next) || out.length === before) break;
    seenCursors.add(next);
    afterId = next;
  }
  return out;
}

async function listGeminiModels(
  ctx: FetchCtx & { auth: PresetAuth; modality: ModelModality },
): Promise<ListedModel[]> {
  const authHeader: Record<string, string> = ctx.apiKey
    ? ctx.auth === "key"
      ? { "x-goog-api-key": ctx.apiKey }
      : { Authorization: `Bearer ${ctx.apiKey}` }
    : {};
  const headers: Record<string, string> = { ...authHeader, ...ctx.headers };
  const endpoint = apiUrl(ctx.baseUrl, versionedPath(ctx.baseUrl, "/models", "v1beta"));
  const out: ListedModel[] = [];
  const seenIds = new Set<string>();
  const seenPages = new Set<string>();
  let pageToken: string | undefined;

  for (let page = 0; page < MAX_PAGES; page++) {
    const url = new URL(endpoint);
    url.searchParams.set("pageSize", "1000");
    if (pageToken) url.searchParams.set("pageToken", pageToken);
    const body = asRecord(await fetchJson(ctx, url.href, headers));
    if (!Array.isArray(body.models)) throw invalidCatalog(ctx.providerId);
    for (const raw of body.models) {
      const entry = asRecord(raw);
      const rawName = str(entry.name)?.trim();
      if (!rawName) continue;
      const methods = entry.supportedGenerationMethods;
      if (Array.isArray(methods) && !methods.some((method) => method === "generateContent")) {
        continue;
      }
      const id = rawName.replace(/^models\//, "");
      if (!id || seenIds.has(id)) continue;
      if (!matchesModality(id, ctx.modality)) continue;
      seenIds.add(id);
      const displayName = str(entry.displayName)?.trim();
      const inputLimit = num(entry.inputTokenLimit);
      out.push({
        id,
        ...(displayName && displayName !== id ? { name: displayName } : {}),
        ...(inputLimit !== undefined && Number.isSafeInteger(inputLimit) && inputLimit >= 1_000
          ? { contextLength: inputLimit }
          : {}),
      });
    }
    const next = str(body.nextPageToken);
    if (!next || seenPages.has(next)) break;
    seenPages.add(next);
    pageToken = next;
  }
  return out;
}

async function listOpenAIModels(
  ctx: FetchCtx & {
    presetId?: ProviderPresetId;
    preset?: ProviderPreset;
    modality: ModelModality;
  },
): Promise<ListedModel[]> {
  const authHeader: Record<string, string> = ctx.apiKey
    ? { Authorization: `Bearer ${ctx.apiKey}` }
    : {};
  const headers: Record<string, string> = { ...authHeader, ...ctx.headers };
  const path = openAIModelsPath(ctx.baseUrl, ctx.preset);
  const url = new URL(apiUrl(ctx.baseUrl, path));
  const openRouterSpeech = ctx.presetId === "openrouter" && ctx.modality === "speech";
  if (openRouterSpeech) url.searchParams.set("output_modalities", "speech");

  const body = asRecord(await fetchJson(ctx, url.href, headers));
  if (!Array.isArray(body.data)) throw invalidCatalog(ctx.providerId);

  const raws: Record<string, unknown>[] = [];
  for (const raw of body.data) {
    const entry = asRecord(raw);
    if (str(entry.id)?.trim()) raws.push(entry);
  }
  const kept =
    ctx.presetId === "github-copilot"
      ? filterCopilotEntries(raws)
      : ctx.presetId === "opencode-zen" || ctx.presetId === "opencode-go"
        ? raws.filter(isOpenCodeChatEntry)
        : raws;
  const seenIds = new Set<string>();
  const out: ListedModel[] = [];
  for (const entry of kept) {
    const id = str(entry.id)!.trim();
    if (seenIds.has(id)) continue;
    if (!openRouterSpeech && !matchesModality(id, ctx.modality)) continue;
    seenIds.add(id);
    const name = parseName(entry, id);
    const created = parseCreated(entry);
    const contextLength = parseContextLength(entry);
    out.push({
      id,
      ...(name ? { name } : {}),
      ...(created !== undefined ? { created } : {}),
      ...(contextLength !== undefined ? { contextLength } : {}),
    });
  }
  return out;
}

function openAIModelsPath(baseUrl: string, preset?: ProviderPreset): string {
  // Endpoints whose chat path omits `/v1` (GitHub Copilot, DeepInfra, Z.ai) or
  // whose root already ends with `/v<n>/openai` (Google OpenAI compat) serve `/models`
  // directly under `baseUrl`.
  if (preset?.path && /^\/(chat\/completions|responses)\b/.test(preset.path)) return "/models";
  if (/\/v\d+[^/]*\/openai$/i.test(baseUrl.replace(/\/+$/, ""))) return "/models";
  return versionedPath(baseUrl, "/models");
}

function matchesModality(id: string, modality: ModelModality): boolean {
  if (modality === "all") return true;
  if (modality === "speech") return SPEECH_PATTERN.test(id);
  return !NON_CHAT_PATTERN.test(id);
}

/**
 * OpenCode's (`opencode-zen` and `opencode-go`) `/models` catalogs carry every
 * modality. Their `type` and `recommended_api` metadata name the entries this
 * package can chat with; decision, image, speech, embedding and video models
 * are not.
 */
const OPENCODE_CHAT_APIS = new Set([
  "chat-completions",
  "responses",
  "messages",
  "generate-content",
  "interactions",
]);

function isOpenCodeChatEntry(entry: Record<string, unknown>): boolean {
  const type = str(entry.type)?.trim();
  if (type && type !== "chat") return false;
  const api = str(entry.recommended_api)?.trim();
  return !api || OPENCODE_CHAT_APIS.has(api);
}

/**
 * Which Copilot `/models` entries the account can actually run: drop models without
 * tool calls, prefer picker-enabled non-disabled ones, falling back to policy-enabled
 * when no picker flag is set.
 */
function filterCopilotEntries(raws: Record<string, unknown>[]): Record<string, unknown>[] {
  const usable = raws.filter((record) => {
    const supports = asRecord(asRecord(record.capabilities).supports);
    return supports.tool_calls !== false;
  });
  const picked = usable.filter(
    (record) =>
      record.model_picker_enabled === true && asRecord(record.policy).state !== "disabled",
  );
  if (picked.length > 0) return picked;
  const enabled = usable.filter((record) => asRecord(record.policy).state === "enabled");
  return enabled.length > 0 ? enabled : usable;
}

function parseName(entry: Record<string, unknown>, id: string): string | undefined {
  for (const key of ["display_name", "name"]) {
    const value = str(entry[key])?.trim();
    if (value && value !== id) return value;
  }
  return undefined;
}

function parseContextLength(entry: Record<string, unknown>): number | undefined {
  for (const key of ["context_length", "max_context_length", "context_window"]) {
    const value = num(entry[key]);
    if (value !== undefined && value >= 1_000) return value;
  }
  const limit = num(asRecord(entry.limit).context);
  return limit !== undefined && limit >= 1_000 ? limit : undefined;
}

function parseCreated(entry: Record<string, unknown>): number | undefined {
  const created = num(entry.created);
  if (created !== undefined) return created * 1000;
  const createdAt = str(entry.created_at);
  if (createdAt) {
    const ms = Date.parse(createdAt);
    if (Number.isFinite(ms)) return ms;
  }
  return undefined;
}

function invalidCatalog(provider: string): ProviderError {
  return new ProviderError(
    provider,
    "invalid",
    `${provider} returned an invalid model list. Fetch the list again.`,
    { code: "models_response_invalid" },
  );
}
