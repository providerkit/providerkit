// Gemini adapter — SSE from POST /v1beta/models/{model}:streamGenerateContent.
//
// Native Gemini, not its OpenAI-compatible shim: only this endpoint carries
// thought signatures, and a signature dropped on the way back costs the model
// its own chain of thought on the next turn. Written straight against the REST
// wire rather than @google/genai, because this package ships zero dependencies
// and the SDK is a Node-shaped one.
//
// Built-in tool shapes, parts and grounding fields follow Vercel's AI SDK
// (Apache-2.0, Copyright 2023 Vercel, Inc.: google-prepare-tools.ts,
// google-language-model.ts, convert-to-google-messages.ts); the byte offsets
// and segment checks follow PydanticAI (MIT). See THIRD_PARTY_NOTICES.
import { repairHistory } from "../context.ts";
import {
  ProviderError,
  streamCut,
  streamError,
  validateMaxAttempts,
  type ErrorKind,
} from "../errors.ts";
import type { HostedToolType } from "../hosted/types.ts";
import {
  ANTIGRAVITY_DAILY_API,
  ANTIGRAVITY_PROD_API,
  ANTIGRAVITY_SKIP_SIGNATURE,
  ANTIGRAVITY_SYSTEM_INSTRUCTION,
  antigravityHeaders,
  antigravitySessionId,
  prepareAntigravitySystemText,
  resolveAntigravityWireModel,
} from "./antigravity.ts";
export {
  ANTIGRAVITY_USER_AGENT,
  ANTIGRAVITY_SYSTEM_INSTRUCTION,
  antigravityHeaders,
  antigravitySessionId,
  antigravityUserAgent,
  resolveAntigravityWireModel,
} from "./antigravity.ts";
import { geminiTokenUsage, type GeminiUsageMetadata } from "./gemini-usage.ts";
import { refuseHostedTools, type HostedCodecs } from "./hosted-codecs.ts";
import {
  schemaPrompt,
  toAntigravityResponseSchema,
  toAntigravityToolSchema,
  toGeminiToolSchema,
} from "../schema.ts";
import { parseToolArgs, settleToolCalls } from "../tool-args.ts";
import { openSse, apiUrl, withRedactedErrors, type FetchLike } from "../transport.ts";
import { configuredFallbacks, type ProviderFallbackConfig } from "../fallback.ts";
import type {
  ChatMessage,
  ContentPart,
  Effort,
  FinishReason,
  JsonWithTools,
  Provider,
  ProviderChunk,
  StreamOptions,
  ToolCall,
  ToolCallDelta,
  ToolChoice,
  ToolDefinition,
} from "../types.ts";

type GeminiThinkingLevel = "MINIMAL" | "LOW" | "MEDIUM" | "HIGH";

/** Gemini REST thinking settings. Send a budget or a level, not both. */
export type GeminiThinkingConfig = { includeThoughts?: boolean } & (
  | { thinkingBudget?: number; thinkingLevel?: never }
  | { thinkingBudget?: never; thinkingLevel?: GeminiThinkingLevel }
);

export interface GeminiConfig extends ProviderFallbackConfig {
  apiKey: string;
  model: string;
  /** Any endpoint speaking the Generative Language REST dialect, including a proxy or
   *  gateway. Defaults to the Generative Language API. */
  baseUrl?: string;
  /** Explicit path override when a backend has custom routing (Antigravity:
   *  `/v1internal:streamGenerateContent?alt=sse`). */
  path?: string;
  /** Send the credential as `Authorization: Bearer` instead of `x-goog-api-key`
   *  (Antigravity OAuth). */
  bearer?: boolean;
  /** Google Antigravity (Cloud Code Assist) project id for the request envelope. */
  projectId?: string;
  /** Header that carries `StreamOptions.sessionId`. */
  sessionHeader?: string;
  /** The id `sessionHeader` carries when a call has no `sessionId`. */
  instanceSessionId?: string;
  /** Names the provider in errors and logs. */
  id?: string;
  /** Forward explicit sampling on a pinned older model known to accept it. Off by default:
   * newer models ignore or reject `temperature` and `topP`. */
  allowLegacySampling?: boolean;
  /** Read the trailing usage frames after a terminal model error before throwing it.
   * Use with a deadline on the request. This does not make a failed reply usable. */
  settleUsageOnTerminalError?: boolean;
  /** Bound default; a per-call `effort` overrides it. */
  effort?: Effort;
  /**
   * Replace the thinking settings for the effective effort and model (without `models/`).
   * Return `undefined` to use Core's default. Not called when no effort is set.
   * Use only with Gemini endpoints that accept these settings. Not supported on Antigravity.
   */
  resolveThinkingConfig?: (effort: Effort, model: string) => GeminiThinkingConfig | undefined;
  /**
   * How the schema rides on a call that also carries tools. See
   * {@link JsonWithTools}. Note that it is the model's answer, not the
   * endpoint's: measured 2026-09-07, `gemini-3.5-flash` and
   * `gemini-3.5-flash-lite` called their tool under `responseJsonSchema` every
   * time, while `gemini-3.8-flash` managed 3/10. `probeJsonWithTools` asks the
   * one you actually serve. Overridable per call.
   */
  jsonWithTools?: JsonWithTools;
  /** Ask for JSON without sending a schema. For calls without tools; an explicit `json`
   * schema still uses the normal schema and tool policy. */
  jsonMode?: boolean;
  /** Include Gemini's reported model version in the finish chunk's source. By default
   * a registry or fallback keeps reporting the configured model, for its price lookup. */
  reportModelVersion?: boolean;
  maxTokens?: number;
  fetchImpl?: FetchLike;
  /** Leave the provider's words out of every error. See `PresetProviderConfig.redactErrors`. */
  redactErrors?: boolean;
  headers?: Record<string, string>;
  /**
   * For providers imported from `@providerkit/core/hosted`.
   * The hosted tools this endpoint runs. Defaults to web search, web fetch,
   * code execution and file search on the Gemini API
   * (generativelanguage.googleapis.com), and to none anywhere else. Vertex
   * and the gateways differ, and one that ignores a tool answers unsearched
   * without saying so. Antigravity runs none.
   */
  servesHostedTools?: readonly HostedToolType[];
}

const DEFAULT_BASE_URL = "https://generativelanguage.googleapis.com";

/** Merge header layers case-insensitively: a later layer replaces an earlier one
 *  with the same name in any case, instead of sending both values. */
function mergeHeaders(...layers: Record<string, string>[]): Record<string, string> {
  const out: Record<string, string> = {};
  const names = new Map<string, string>();
  for (const layer of layers) {
    for (const [name, value] of Object.entries(layer)) {
      const lower = name.toLowerCase();
      const existing = names.get(lower);
      if (existing !== undefined) delete out[existing];
      names.set(lower, name);
      out[name] = value;
    }
  }
  return out;
}

/**
 * Prepend the caller's system prompt to the first user turn as a leading
 * `<system-instructions>` part. Cloud Code classifies `systemInstruction`
 * text and answers some of Claude Code's default prompt with an opaque 429
 * RESOURCE_EXHAUSTED, while the same text is accepted inside `contents`. A
 * model-first turn or a function-response-first turn gets a new leading user
 * turn instead, so the system part never shares a turn with tool results.
 */
function prependAntigravitySystemPrompt(
  contents: { role: "user" | "model"; parts: unknown[] }[],
  systemText: string,
): void {
  if (!systemText) return;
  const part = { text: `<system-instructions>\n${systemText}\n</system-instructions>` };
  const first = contents[0];
  const firstPart = first?.parts[0];
  const firstIsFunctionResponse =
    typeof firstPart === "object" &&
    firstPart !== null &&
    !Array.isArray(firstPart) &&
    "functionResponse" in firstPart;
  if (first && first.role === "user" && !firstIsFunctionResponse) {
    first.parts.unshift(part);
  } else {
    contents.unshift({ role: "user", parts: [part] });
  }
}

/** The first non-empty user message's text, the conversation's cache key on
 *  Antigravity when the caller passes no session id. */
function antigravityConversationSeed(messages: readonly ChatMessage[]): string | undefined {
  for (const message of messages) {
    if (message.role !== "user") continue;
    const text =
      typeof message.content === "string"
        ? message.content
        : message.content
            .filter((part): part is Extract<ContentPart, { type: "text" }> => part.type === "text")
            .map((part) => part.text)
            .join("\n");
    if (text.trim().length > 0) return text;
  }
  return undefined;
}

/**
 * Gemini 3+ thinking dial.
 *
 * Measured across all 17 text models on 2026-10-21:
 * - Only `gemini-3-flash*`, `gemini-3.5-flash*`, `gemini-3.6-flash`, and the
 *   `flash-lite` models accept `MINIMAL` (which spends 0 thought tokens).
 * - `gemini-3.7-flash`, `gemini-3.8-flash`, `gemini-4-*`, `gemini-flash-latest`,
 *   and every Pro model answer `MINIMAL` with `400 Thinking level MINIMAL is not
 *   supported for this model`, and take `LOW` as their lowest level.
 *
 * Sent as the REST enum NAMES. The SDK's `ThinkingLevel` members serialize to
 * exactly these strings, so nothing is lost by writing them out.
 */
const THINKING_LEVEL: Record<Exclude<Effort, "none">, GeminiThinkingLevel> = {
  low: "LOW",
  medium: "MEDIUM",
  high: "HIGH",
  max: "HIGH",
};

const TAKES_MINIMAL_THINKING =
  /^gemini-(?:3(?:\.[056])?-flash(?:-preview|-lite(?:-preview)?)?|3\.1-flash-lite(?:-preview)?|flash-lite-latest)$/i;

function geminiThinkingLevel(model: string, effort: Effort): GeminiThinkingLevel {
  if (effort !== "none") return THINKING_LEVEL[effort];
  return TAKES_MINIMAL_THINKING.test(model) ? "MINIMAL" : "LOW";
}

/**
 * Gemini 2.x thinking budget dial (tokens). Gemini 2.5 takes `thinkingBudget`
 * (0 disables thinking) and has no level. Every newer model takes
 * `thinkingLevel`, and Google has said the next ones answer a budget with a
 * 400 instead of remapping it.
 */
const GEMINI_2_THINKING_BUDGET: Record<Effort, number> = {
  none: 0,
  low: 1024,
  medium: 4096,
  high: 8192,
  max: 16384,
};

/** A turn in Gemini's history. `model` is its word for the assistant. */
export interface GeminiContent {
  role: "user" | "model";
  parts: unknown[];
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Tool-call arguments as the OBJECT Gemini's `functionCall.args` requires.
 *
 * A bare JSON scalar or array is wrapped rather than rejected. The shared
 * `parseToolArgs` drops a non-object as a protocol violation, which is right
 * for reading a fresh tool call and wrong here, where replaying `{}` deletes an
 * argument the model did send. Everything else defers to it, so a truncated or
 * double-escaped argument string is salvaged on replay rather than degraded to
 * `{}`.
 */
function parseArgs(json: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(json);
    if (!isJsonObject(parsed)) return { value: parsed };
  } catch {
    // Unparseable — the salvage below is the whole point.
  }
  return parseToolArgs(json);
}

function functionCallPart(call: ToolCall, skipSignature = false): unknown {
  const signature =
    call.thoughtSignature ?? (skipSignature ? ANTIGRAVITY_SKIP_SIGNATURE : undefined);
  return {
    functionCall: { id: call.id, name: call.name, args: parseArgs(call.arguments) },
    // Replayed verbatim: this is the model's own reasoning token, and without
    // it the next turn starts from a chain of thought that no longer includes
    // the call it just made. Antigravity fills in its placeholder token when a
    // call has none, because Cloud Code 400s a Gemini 3+ call without one.
    ...(signature ? { thoughtSignature: signature } : {}),
  };
}

/** Same rule for a tool RESULT, which `functionResponse.response` also requires
 *  as an object. Plain text (the common case) rides under `output`. */
function toResponseObject(content: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(content);
    return isJsonObject(parsed) ? parsed : { output: parsed };
  } catch {
    return { output: content };
  }
}

/**
 * Our messages → Gemini contents.
 *
 * Three shape differences the rest of the adapter must not have to know about:
 * system text is lifted out and merged into ONE instruction (Gemini takes a
 * single one, not a role in the turn list); assistant turns are role `model`
 * and carry tool calls as `functionCall` parts with the thought signature
 * beside them; tool results are role `user` with a `functionResponse` part
 * naming the FUNCTION, since Gemini pairs a result to its call by name.
 *
 * A run of results is ONE user turn: Gemini answers a model turn's parallel
 * calls with every response together, and spread over several turns it 400s
 * that the response count does not match the call count. The responses go
 * first, in call order, and the run's images follow them all, the way the
 * OpenAI dialect places them.
 *
 * A model turn that ran built-in tools goes back to `provider`, the one that
 * made it, as the parts it came in: the code and its result, the server
 * tool's call and response with their thought signatures, which Gemini needs
 * returned unchanged when built-ins and functions share a turn.
 */
export function toGeminiContents(
  messages: readonly ChatMessage[],
  provider?: string,
): { system?: string; contents: GeminiContent[] } {
  return geminiContents(messages, provider);
}

/** @internal Hosted replay stays outside the plain converter. */
export function geminiContents(
  messages: readonly ChatMessage[],
  provider?: string,
  replay?: HostedCodecs["gemini"]["replay"],
  /**
   * Antigravity signature replay: `"gemini"` stamps the placeholder signature
   * on every function call that has none; `"other"` (Claude and the rest)
   * stamps only the first call of each turn. Absent for native Gemini.
   */
  signatureMode?: "gemini" | "other",
): {
  system?: string;
  contents: GeminiContent[];
} {
  let system = "";
  const contents: GeminiContent[] = [];
  // The open run of tool results: its parts, and how many lead with a response.
  let results: { parts: unknown[]; responses: number } | undefined;

  for (const message of messages) {
    if (message.role === "user" || message.role === "assistant") results = undefined;
    switch (message.role) {
      case "system":
        system = system ? `${system}\n\n${message.content}` : message.content;
        break;

      case "user":
        // An image and a file ride the same way, as bytes and their media
        // type. This is the one wire that takes a file.
        contents.push({
          role: "user",
          parts:
            typeof message.content === "string"
              ? [{ text: message.content }]
              : message.content.map((part) =>
                  part.type === "text"
                    ? { text: part.text }
                    : { inlineData: { mimeType: part.mimeType, data: part.data } },
                ),
        });
        break;

      case "assistant": {
        const replayed =
          provider === undefined ? undefined : replay?.(message, provider, functionCallPart);
        if (replayed) {
          contents.push({ role: "model", parts: replayed });
          break;
        }
        const parts: unknown[] = [];
        if (message.content) parts.push({ text: message.content });
        for (const [index, call] of (message.toolCalls ?? []).entries()) {
          const skipSignature =
            signatureMode === "gemini" ||
            (signatureMode === "other" && index === 0 && !call.thoughtSignature);
          parts.push(functionCallPart(call, skipSignature));
        }
        // An assistant turn with neither text nor calls has no representation
        // here, and an empty `parts` is a 400.
        if (parts.length > 0) contents.push({ role: "model", parts });
        break;
      }

      case "tool": {
        if (!results) {
          results = { parts: [], responses: 0 };
          contents.push({ role: "user", parts: results.parts });
        }
        results.parts.splice(results.responses, 0, {
          functionResponse: {
            id: message.toolCallId,
            name: message.name,
            response: toResponseObject(message.content),
          },
        });
        results.responses += 1;
        for (const image of message.images ?? []) {
          results.parts.push({ inlineData: { mimeType: image.mimeType, data: image.data } });
        }
        break;
      }
    }
  }

  return { ...(system ? { system } : {}), contents };
}

/**
 * `auto` and an absent choice are Gemini's own default, so the field is omitted
 * rather than sent as AUTO, except on Antigravity where Cloud Code's advisory
 * clients spell AUTO out. `required` and a pinned tool are both mode ANY:
 * the pin is the allow-list, not the mode, and Cloud Code 400s a pin that names
 * a function it was never given (the reference client drops it instead).
 */
function toToolConfig(
  choice: ToolChoice | undefined,
  tools: readonly ToolDefinition[],
  isAntigravity: boolean,
): unknown {
  if (choice === undefined) return undefined;
  if (choice === "auto") {
    return isAntigravity ? { functionCallingConfig: { mode: "AUTO" } } : undefined;
  }
  if (choice === "none") return { functionCallingConfig: { mode: "NONE" } };
  if (choice === "required") return { functionCallingConfig: { mode: "ANY" } };
  if (isAntigravity && !tools.some((tool) => tool.name === choice.name)) return undefined;
  return { functionCallingConfig: { mode: "ANY", allowedFunctionNames: [choice.name] } };
}

/**
 * Gemini takes at most five stop sequences. Empty strings and repeats are
 * dropped before the cap, as the reference client does, so one bad entry does
 * not cost a valid one its place.
 */
function normalizeStopSequences(sequences: readonly string[]): string[] {
  const out: string[] = [];
  for (const sequence of sequences) {
    if (sequence.length === 0 || out.includes(sequence)) continue;
    out.push(sequence);
    if (out.length === 5) break;
  }
  return out;
}

const ANTIGRAVITY_MAX_OUTPUT_TOKENS = 65_536;
const ANTIGRAVITY_DEFAULT_THINKING_BUDGET = 16_000;
const ANTIGRAVITY_MAX_THINKING_BUDGET = 128_000;
const ANTIGRAVITY_SMALL_THINKING_BUDGET = 32;

/** The version digits after `gemini-`, such as `4` or `2.5`. */
function geminiVersion(model: string): string | undefined {
  return /gemini-(\d+(?:\.\d+)?)/i.exec(model)?.[1];
}

/** Whether Antigravity enables thinking for this model: Gemini 3+, or any id
 *  that says "thinking". Claude models and the rest take none in this wire. */
function isAntigravityThinkingModel(wireModel: string): boolean {
  const lower = wireModel.toLowerCase();
  if (!lower.includes("gemini")) return false;
  if (lower.includes("thinking")) return true;
  const major = /gemini-(\d+)/.exec(lower)?.[1];
  return major !== undefined && Number.parseInt(major, 10) >= 3;
}

/** Gemini 2.5 takes at most 24,576 thinking tokens; newer models 128,000. */
function clampAntigravityThinkingBudget(wireModel: string, requested: number): number {
  const limit = geminiVersion(wireModel) === "2.5" ? 24_576 : ANTIGRAVITY_MAX_THINKING_BUDGET;
  return Math.min(requested, limit);
}

/**
 * Antigravity's Gemini generation config, from the reference client: Cloud Code
 * caps maxOutputTokens at 65,536 and expects an explicit thinking budget on
 * thinking models. A tiny maxTokens gets a 32-token budget so thinking cannot
 * spend the whole allowance and leave no answer; a maxTokens at or below the
 * budget is raised past it, as the API requires.
 */
function antigravityGeminiGeneration(
  wireModel: string,
  maxTokens: number | undefined,
): { maxOutputTokens?: number; thinkingConfig?: GeminiThinkingConfig } {
  let max =
    maxTokens === undefined ? undefined : Math.min(maxTokens, ANTIGRAVITY_MAX_OUTPUT_TOKENS);
  let thinkingConfig: GeminiThinkingConfig | undefined;
  if (isAntigravityThinkingModel(wireModel)) {
    const budget =
      max !== undefined && max <= 1024
        ? ANTIGRAVITY_SMALL_THINKING_BUDGET
        : clampAntigravityThinkingBudget(wireModel, ANTIGRAVITY_DEFAULT_THINKING_BUDGET);
    thinkingConfig = { includeThoughts: max === undefined || max > 256, thinkingBudget: budget };
    if (max !== undefined && max <= budget) {
      max = Math.min(budget + Math.max(max, 8192), ANTIGRAVITY_MAX_OUTPUT_TOKENS);
    }
  }
  return {
    ...(max !== undefined ? { maxOutputTokens: max } : {}),
    ...(thinkingConfig ? { thinkingConfig } : {}),
  };
}

/**
 * Every finish reason Gemini documents (the generate-content reference, read
 * 2026-10-19), decided one by one. Anything this switch did not name used to
 * read as `stop`, so a call the model botched (`MALFORMED_FUNCTION_CALL`) or a
 * turn that ended for no stated reason (`OTHER`) came back as a finished, empty
 * answer. After a tool result, `requireContent` takes an empty `stop` as the
 * model choosing to say nothing, so nothing retried it.
 */
function mapFinishReason(provider: string, reason: string): FinishReason {
  const fail = (kind: ErrorKind, why: string): never => {
    throw new ProviderError(provider, kind, `${provider} ended the turn on ${reason}: ${why}`, {
      code: reason,
    });
  };
  switch (reason) {
    case "STOP":
      return "stop";
    // The output cap. CONTINUATION is the same cap with a token to carry on,
    // which this adapter never sends back.
    case "MAX_TOKENS":
    case "CONTINUATION":
      return "length";
    // A filter on what was said or drawn. The text so far stands and the
    // finish says why it ended, as `content_filter` does on every wire. A
    // retry would mostly meet the same filter.
    case "SAFETY":
    case "PROHIBITED_CONTENT":
    case "BLOCKLIST":
    case "SPII":
    case "RECITATION":
    case "LANGUAGE":
    case "ESCALATION":
    case "IMAGE_SAFETY":
    case "IMAGE_PROHIBITED_CONTENT":
    case "IMAGE_RECITATION":
      return "content_filter";
    // The request lost a thought signature, and the same request loses it
    // again. A bug in what was sent, so nothing retries it.
    case "MISSING_THOUGHT_SIGNATURE":
      return fail("invalid", "the request is missing a thought signature");
    // The account was limited for a policy violation. Benched like a refused
    // key, so a key pool moves to another project.
    case "PUP_LIMITED_DISABLED":
      return fail("auth", "the account is limited or disabled");
    // The model broke its own turn: a call it could not form, one with no tool
    // offered, too many in a row, a malformed reply, an image it never made.
    // The same request usually works on the next try.
    case "MALFORMED_FUNCTION_CALL":
    case "UNEXPECTED_TOOL_CALL":
    case "TOO_MANY_TOOL_CALLS":
    case "MALFORMED_RESPONSE":
    case "NO_IMAGE":
      return fail("overload", "the model broke its own turn");
    // These say nothing about why, and a reason added after this list says
    // nothing we can read. Neither proves the answer is whole.
    case "OTHER":
    case "IMAGE_OTHER":
    case "FINISH_REASON_UNSPECIFIED":
    default:
      return fail("overload", "it gave no reason that shows the answer is complete");
  }
}

export interface GeminiPart {
  text?: string;
  /** Marks the parts that are the model's reasoning. Absent on the answer. */
  thought?: boolean;
  thoughtSignature?: string;
  functionCall?: { id?: string; name?: string; args?: Record<string, unknown> };
  /** Code the code execution tool ran, and what came of it, paired by order. */
  executableCode?: { language?: string; code?: string };
  codeExecutionResult?: { outcome?: string; output?: string };
  /** A built-in tool's call and response, on Gemini 3 with function tools. */
  toolCall?: { id?: string; toolType?: string; args?: Record<string, unknown> };
  toolResponse?: { id?: string; toolType?: string; response?: unknown };
}

export interface GroundingSegment {
  /** Offsets count UTF-8 bytes in the named Part, or the answer when absent. */
  partIndex?: number;
  startIndex?: number;
  endIndex?: number;
  text?: string;
}

export interface GroundingChunk {
  web?: { uri?: string; title?: string };
  retrievedContext?: { uri?: string; title?: string; text?: string };
}

/** What a grounded answer read, and which of its sentences each source backs. */
export interface GroundingMetadata {
  webSearchQueries?: string[];
  groundingChunks?: GroundingChunk[];
  groundingSupports?: { segment?: GroundingSegment; groundingChunkIndices?: number[] }[];
  searchEntryPoint?: { renderedContent?: string };
}

/** Google's `google.rpc.Status`: an HTTP `code`, the canonical `status` name,
 *  and `details`, which is where RetryInfo's `retryDelay` rides. */
interface GeminiStatus {
  code?: number;
  message?: string;
  status?: string;
  details?: unknown;
}

export interface GeminiResponse {
  modelVersion?: string;
  candidates?: {
    content?: { parts?: GeminiPart[] };
    finishReason?: string;
    groundingMetadata?: GroundingMetadata;
    urlContextMetadata?: { urlMetadata?: { retrievedUrl?: string; urlRetrievalStatus?: string }[] };
  }[];
  usageMetadata?: GeminiUsageMetadata;
  /** Present only on the in-band failure below. Never on a real candidate. */
  error?: GeminiStatus;
  /** A prompt Gemini refused outright: no candidate at all, just the reason. */
  promptFeedback?: { blockReason?: string };
}

export function createGeminiProvider(config: GeminiConfig): Provider {
  return geminiProvider(config);
}

/** @internal Shared by the plain and hosted entry points. */
export function geminiProvider(config: GeminiConfig, codecs?: HostedCodecs): Provider {
  const baseUrl = config.baseUrl ?? DEFAULT_BASE_URL;
  const id = config.id ?? "gemini";
  const isAntigravity = id === "antigravity";
  if (isAntigravity && config.resolveThinkingConfig !== undefined) {
    throw new ProviderError(
      id,
      "invalid",
      "Antigravity does not support resolveThinkingConfig. Leave it unset.",
    );
  }
  const instanceSessionId =
    config.sessionHeader || isAntigravity ? (config.instanceSessionId ?? crypto.randomUUID()) : "";

  const provider: Provider = {
    id,
    model: config.model,

    async *createStream(
      messages: ChatMessage[],
      tools: ToolDefinition[],
      opts: StreamOptions = {},
    ): AsyncIterable<ProviderChunk> {
      const { maxAttempts } = opts;
      validateMaxAttempts(maxAttempts);
      if (!codecs) refuseHostedTools(id, opts, messages);
      const effort = opts.effort ?? config.effort;
      const maxTokens = opts.maxTokens ?? config.maxTokens;
      // A model id copied out of Gemini's docs is often already `models/…`, and
      // the doubled segment 404s as "model not found" — a confusing way to
      // learn about a prefix.
      const model = (opts.model ?? config.model).replace(/^models\//, "");
      const wireModel = isAntigravity ? resolveAntigravityWireModel(model) : model;
      // Repaired first: a result with no call, or a call with no result, is a
      // 400 that loses the turn. See repairHistory.
      const { system, contents } = geminiContents(
        repairHistory(messages).messages,
        id,
        codecs?.gemini.replay,
        isAntigravity
          ? wireModel.toLowerCase().includes("gemini")
            ? "gemini"
            : "other"
          : undefined,
      );
      const isGemini3 = /gemini-3/i.test(model);
      // Not `!isGemini3`: `gemini-flash-latest` and models newer than 3 are not
      // Gemini 3 either, and they must get a level.
      const isGemini2 = /gemini-2/i.test(model);
      const hosted = codecs?.gemini.plan(
        config,
        baseUrl,
        id,
        isAntigravity,
        isGemini2,
        tools,
        opts,
      );

      const generationConfig: Record<string, unknown> = {};
      if (maxTokens !== undefined) generationConfig.maxOutputTokens = maxTokens;
      // Newer models ignore or reject sampling controls. An explicitly pinned older
      // endpoint may use them; a normal fallback chain still omits them.
      if (config.allowLegacySampling) {
        if (opts.temperature !== undefined) generationConfig.temperature = opts.temperature;
        if (opts.topP !== undefined) generationConfig.topP = opts.topP;
      }
      const stopSequences = opts.stopSequences ? normalizeStopSequences(opts.stopSequences) : [];
      if (stopSequences.length > 0) generationConfig.stopSequences = stopSequences;
      if (isAntigravity && wireModel.toLowerCase().includes("gemini")) {
        // Cloud Code takes its own Gemini generation limits: a 65,536 max output
        // cap and an explicit thinking budget on thinking models, which here
        // comes from maxTokens (the seam has no separate budget knob; the wire
        // model id already names the effort).
        const antigravity = antigravityGeminiGeneration(wireModel, maxTokens);
        if (antigravity.maxOutputTokens !== undefined) {
          generationConfig.maxOutputTokens = antigravity.maxOutputTokens;
        }
        if (antigravity.thinkingConfig)
          generationConfig.thinkingConfig = antigravity.thinkingConfig;
      }
      // No effort means the model's own dynamic thinking. Sending MINIMAL / 0 here
      // would switch that off for a caller who never asked, which is the whole
      // reason the seam treats an absent effort as "never sent".
      if (effort && !isAntigravity) {
        const thinking = config.resolveThinkingConfig?.(effort, model);
        if (thinking?.thinkingBudget !== undefined && thinking.thinkingLevel !== undefined) {
          throw new ProviderError(
            id,
            "invalid",
            `${id}: resolveThinkingConfig must return either thinkingBudget or thinkingLevel, not both.`,
          );
        }
        generationConfig.thinkingConfig =
          thinking ??
          (isGemini2
            ? { thinkingBudget: GEMINI_2_THINKING_BUDGET[effort] }
            : { thinkingLevel: geminiThinkingLevel(model, effort) });
      }
      // A schema that shares its call with tools pins the decoder, and a pinned
      // decoder cannot emit a functionCall — the model narrates the call it
      // could not make and the turn ends, with nothing logged. See
      // `jsonWithTools` for what that costs and which models it costs it on.
      //
      // On Gemini 2.x it is not a bet at all: the API refuses the combination
      // outright with `400 "Function calling with a response mime type:
      // 'application/json' is unsupported"`, so the prompt is the only way a
      // schema travels beside tools there. Gemini 3 serves both, and there the
      // setting is the caller's measured preference. A built-in tool is a tool
      // here too: the prompt is the one route that works beside it everywhere.
      // Antigravity's Cloud Code backend has not been shown to accept a response
      // schema beside tools either, so the prompt carries it there as well.
      const promptCarried =
        (tools.length > 0 || (hosted?.tools.length ?? 0) > 0) &&
        ((opts.jsonWithTools ?? config.jsonWithTools) === "prompt" || !isGemini3 || isAntigravity);
      // Cloud Code rejects `responseJsonSchema` and takes only the older
      // `responseSchema` subset; a schema outside that subset rides in the
      // prompt, so a reply still asks for the right shape instead of 400ing.
      const antigravitySchema =
        isAntigravity && opts.json && !promptCarried
          ? toAntigravityResponseSchema(opts.json.schema)
          : undefined;
      const schemaInPrompt =
        opts.json !== undefined &&
        (promptCarried || (isAntigravity && antigravitySchema === undefined));
      if (opts.json && !schemaInPrompt) {
        generationConfig.responseMimeType = "application/json";
        if (isAntigravity) {
          generationConfig.responseSchema = antigravitySchema;
        } else {
          // `responseJsonSchema` takes JSON Schema as written; `responseSchema`
          // is Gemini's own trimmed dialect and rejects most of what a real
          // schema carries.
          generationConfig.responseJsonSchema = toGeminiToolSchema(opts.json.schema);
        }
      } else if (!opts.json && config.jsonMode) {
        if (tools.length || hosted?.tools.length) {
          throw new ProviderError(
            id,
            "invalid",
            "Gemini JSON mode without a schema requires a call without tools.",
          );
        }
        generationConfig.responseMimeType = "application/json";
      }

      if (opts.serviceTier) {
        throw new ProviderError(
          id,
          "invalid",
          `${id}: Gemini has no service tier switch. Leave serviceTier unset for Gemini models.`,
        );
      }
      const request: Record<string, unknown> = { contents, generationConfig };
      // A Content, not the bare string the SDK accepts — REST rejects a string.
      // The prompt-carried schema rides as a second part, after the caller's
      // own text: this shape's cache is a prefix too, so a per-call schema in
      // front of the conversation would cold-start it on every change.
      const schemaText = opts.json && schemaInPrompt ? schemaPrompt(opts.json.schema) : undefined;
      if (isAntigravity) {
        // Cloud Code classifies systemInstruction text: only the Antigravity
        // identity sentence stays there, and the caller's prompt (billing
        // header stripped, client names neutralized) moves into the first
        // user turn.
        const callerSystem = system ? prepareAntigravitySystemText(system) : "";
        prependAntigravitySystemPrompt(
          contents,
          [callerSystem, schemaText].filter(Boolean).join("\n\n"),
        );
        request.systemInstruction = {
          role: "user",
          parts: [{ text: ANTIGRAVITY_SYSTEM_INSTRUCTION }],
        };
      } else {
        const systemParts = [
          ...(system ? [{ text: system }] : []),
          ...(schemaText ? [{ text: schemaText }] : []),
        ];
        if (systemParts.length > 0) request.systemInstruction = { parts: systemParts };
      }
      // Gemini has no switch for one call per turn. Sending the request anyway
      // would hand back the parallel calls the caller ruled out.
      if (tools.length > 0 && opts.parallelToolCalls === false) {
        throw new ProviderError(
          id,
          "invalid",
          `${id}: Gemini can't limit a turn to one tool call. Leave parallelToolCalls unset ` +
            "for Gemini models, or run the calls it returns one at a time.",
        );
      }
      const builtIns = hosted?.tools ?? [];
      if (tools.length > 0 || builtIns.length > 0) {
        request.tools = [
          ...(tools.length > 0
            ? [
                {
                  functionDeclarations: tools.map((tool) => ({
                    name: tool.name,
                    description: tool.description,
                    // Antigravity (Cloud Code Assist) still expects the OpenAPI-subset
                    // `parameters` field; the Gemini API and OpenCode Zen take standard
                    // JSON Schema in `parametersJsonSchema` (cc-proxy 0.2.8).
                    ...(isAntigravity
                      ? { parameters: toAntigravityToolSchema(tool.inputSchema) }
                      : { parametersJsonSchema: toGeminiToolSchema(tool.inputSchema) }),
                  })),
                },
              ]
            : []),
          ...builtIns,
        ];
      }
      if (tools.length > 0) {
        // Pointless without declarations, and Gemini 400s on a tool config that
        // names a function it was never given. Built-ins beside functions need
        // the mode that lets both run and the server's own calls streamed back,
        // which then go back with the turn (google-prepare-tools.ts:187-231).
        // A forced choice never gets here with built-ins: it is refused.
        const toolConfig =
          builtIns.length > 0
            ? {
                functionCallingConfig: { mode: "VALIDATED" },
                includeServerSideToolInvocations: true,
              }
            : toToolConfig(opts.toolChoice, tools, isAntigravity);
        if (toolConfig) request.toolConfig = toolConfig;
      }

      const rawHeaders = { ...config.headers };
      const headerProjectId = rawHeaders["x-antigravity-project"];
      delete rawHeaders["x-antigravity-project"];

      let wireBody: Record<string, unknown> = request;
      let antigravitySession: string | undefined;
      if (isAntigravity) {
        // The client's session id when it sends one; otherwise a stable digest
        // of the project and the first user message, so cache affinity survives
        // clients that send no session and processes that restart.
        const conversation = antigravityConversationSeed(messages);
        const seed =
          opts.sessionId ||
          (conversation
            ? `${config.projectId ?? headerProjectId ?? ""}\0${conversation}`
            : instanceSessionId);
        antigravitySession = await antigravitySessionId(seed);
        request.sessionId = antigravitySession;
        if (wireModel.includes("claude") && !request.toolConfig) {
          request.toolConfig = { functionCallingConfig: { mode: "VALIDATED" } };
        }
        wireBody = {
          model: wireModel,
          userAgent: "antigravity",
          requestType: "agent",
          project: config.projectId ?? headerProjectId ?? "",
          requestId: `agent-${crypto.randomUUID()}`,
          request,
        };
      }

      const versionedBase = /\/v\d+[^/]*$/i.test(baseUrl.replace(/\/+$/, ""));
      const defaultPath = `${versionedBase ? "" : "/v1beta"}/models/${model}:streamGenerateContent?alt=sse`;
      const path = config.path ?? defaultPath;
      const useBearer = config.bearer || isAntigravity;
      const authHeader: Record<string, string> = config.apiKey
        ? useBearer
          ? { authorization: `Bearer ${config.apiKey}` }
          : { "x-goog-api-key": config.apiKey }
        : {};
      const headers = mergeHeaders(
        isAntigravity ? antigravityHeaders(antigravitySession) : {},
        authHeader,
        rawHeaders,
        config.sessionHeader ? { [config.sessionHeader]: opts.sessionId ?? instanceSessionId } : {},
      );

      const bases =
        isAntigravity && baseUrl.replace(/\/+$/, "") === ANTIGRAVITY_DAILY_API
          ? [ANTIGRAVITY_DAILY_API, ANTIGRAVITY_PROD_API]
          : [baseUrl];

      let sawFunctionCalls = false;
      let callIndex = 0;
      let finished = false;
      let emitted = false;
      let terminalError: ProviderError | undefined;
      function failTerminal(error: ProviderError): void {
        if (!config.settleUsageOnTerminalError) throw error;
        terminalError ??= error;
        // The server already answered this call. Only usage may follow it.
        finished = true;
        emitted = true;
      }
      const hostedStream = codecs?.gemini.stream(id, hosted?.hosted ?? [], isGemini2);

      for (let baseIdx = 0; baseIdx < bases.length; baseIdx++) {
        const currentBase = bases[baseIdx]!;
        let modelVersion: string | undefined;
        try {
          const stream = await openSse({
            // Without `?alt=sse` the response is one long JSON array that only
            // parses once complete, which is not a stream.
            url: apiUrl(currentBase, path),
            headers,
            body: wireBody,
            provider: id,
            ...(opts.signal ? { signal: opts.signal } : {}),
            ...(config.fetchImpl ? { fetchImpl: config.fetchImpl } : {}),
            ...(opts.onActivity ? { onActivity: opts.onActivity } : {}),
            ...(opts.onRateLimit ? { onRateLimit: opts.onRateLimit } : {}),
            // This wire has no terminal event to stop at, so the finish reason is
            // the end: a read that dies after it can cost a late usage record, never
            // the answer.
            finished: () => finished,
          });
          for await (const data of stream.frames) {
            let parsed: GeminiResponse & { response?: GeminiResponse };
            try {
              parsed = JSON.parse(data) as GeminiResponse & { response?: GeminiResponse };
            } catch {
              continue;
            }
            const chunk = parsed.response ?? parsed;
            if (
              config.reportModelVersion &&
              typeof chunk.modelVersion === "string" &&
              chunk.modelVersion
            ) {
              modelVersion = chunk.modelVersion;
            }

            // `?alt=sse` commits to 200 the moment the headers go out, so a
            // throttle or an overload landing after that arrives here as a
            // google.rpc.Status in the body rather than as a status line.
            if (chunk.error) throw streamError(id, parsed, stream.headers);
            // A blocked PROMPT has no candidate to finish, so it reads as a cut
            // stream — retried, into the same block. It is a content failure.
            const blocked = chunk.promptFeedback?.blockReason;
            if (blocked) {
              failTerminal(
                new ProviderError(id, "content", `${id}: the prompt was blocked (${blocked})`, {
                  code: blocked,
                }),
              );
            }

            if (chunk.usageMetadata) {
              emitted = true;
              const tokenUsage = geminiTokenUsage(chunk.usageMetadata);
              yield { type: "usage", usage: hostedStream?.usage(tokenUsage) ?? tokenUsage };
            }

            if (terminalError) continue;
            const candidate = chunk.candidates?.[0];
            if (!candidate) continue;
            hostedStream?.candidate(candidate);

            // Coalesce text per frame, but emit hosted work at once: validating
            // a later function call can throw, and must never hide a paid run
            // from retry and fallback (invariant 19).
            let reasoning = "";
            let content = "";
            const toolCalls: ToolCallDelta[] = [];
            for (const [partIndex, part] of (candidate.content?.parts ?? []).entries()) {
              const ran = hostedStream?.part(part, partIndex, content.length);
              if (ran) {
                if (ran.delta) {
                  emitted = true;
                  yield { type: "delta", hosted: [ran.delta] };
                }
                continue;
              }
              if (part.text !== undefined) {
                if (part.thought) reasoning += part.text;
                else content += part.text;
                continue;
              }
              const call = part.functionCall;
              if (!call) continue;
              const index = callIndex++;
              const identity = { index, id: call.id ?? "", name: call.name ?? "" };
              // The part is the whole call, so it is settled here: one with no
              // name can't run, and one with no id gets one the way the other
              // three wires mint it. Gemini omits the id on a single-call turn, and
              // the seam's consumers pair a result back to its call by id.
              settleToolCalls(id, [identity]);
              toolCalls.push({
                ...identity,
                // Whole and already assembled — unlike the OpenAI shape, Gemini
                // never fragments an argument object across chunks.
                arguments: JSON.stringify(call.args ?? {}),
                ...(part.thoughtSignature ? { thoughtSignature: part.thoughtSignature } : {}),
              });
            }

            if (reasoning) {
              emitted = true;
              yield { type: "delta", reasoning };
            }
            if (content) {
              emitted = true;
              hostedStream?.text(content);
              yield { type: "delta", content };
            }
            if (toolCalls.length > 0) {
              sawFunctionCalls = true;
              emitted = true;
              yield { type: "delta", toolCalls };
            }

            if (candidate.finishReason) {
              // Mapped first: a reason that throws must not be dressed as tool_calls.
              let finishReason: FinishReason;
              try {
                finishReason = mapFinishReason(id, candidate.finishReason);
              } catch (error) {
                if (!(error instanceof ProviderError)) throw error;
                failTerminal(error);
                continue;
              }
              finished = true;
              emitted = true;
              if (hostedStream) yield* hostedStream.close();
              yield {
                type: "finish",
                ...(modelVersion ? { source: { provider: id, model: modelVersion } } : {}),
                // Gemini routinely reports STOP on a turn that called tools, and a
                // caller reading that as "done" drops the tool round entirely.
                // Only STOP is promoted, as on the other three wires: a length cut
                // or a filter may be what broke the call (invariant 10).
                finishReason:
                  sawFunctionCalls && finishReason === "stop" ? "tool_calls" : finishReason,
              };
            }
          }
          if (terminalError) throw terminalError;
          break;
        } catch (err) {
          const canFallback =
            !emitted &&
            maxAttempts !== 1 &&
            baseIdx === 0 &&
            bases.length > 1 &&
            err instanceof ProviderError &&
            (err.status === 403 ||
              err.status === 404 ||
              err.status === 500 ||
              err.status === 502 ||
              err.status === 503 ||
              err.status === 504);
          if (canFallback) continue;
          throw err;
        }
      }
      // Gemini states a finish reason on the last candidate of every turn it
      // completes; a stream that closes without one was cut.
      if (!finished) throw streamCut(id);
    },
  };

  return configuredFallbacks(
    config.redactErrors ? withRedactedErrors(provider) : provider,
    config,
    codecs,
  );
}
