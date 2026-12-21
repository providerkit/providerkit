// OpenCode Zen v2 wire (2026-12): the pieces the OpenCode CLI sends that Zen's
// free-tier gate checks. Mirrors 12errh/zen-proxy's zen-proxy.mjs and cc-proxy's
// src/providers/opencode/{identity,zen_agent}.rs.
//
// Zen treats free-model traffic as its own CLI's: the request has to carry a
// CLI-shaped session + project identity, b3/traceparent tracing headers, the
// OpenCode harness preamble in its system text, the CLI's full tool manifest
// ahead of the caller's tools, and a session id whose leading hex encodes a
// recent creation time. Requests missing any of these get 403 FreeTierError or
// 429 FreeUsageLimitError no matter how sound the prompt is. The gate also
// refuses caller tool names that collide with the manifest, differ from it
// only by case, contain "terminal", or form certain combinations, so every
// caller tool travels under a snake_case alias and is renamed back in replies.
//
// Free anonymous access also needs Bun's fetch TLS/HTTP fingerprint; a Node or
// browser fetch is refused with 429 before the body is read. That part lives
// with the host runtime, not here.
import { OPENCODE_AGENT_PREAMBLE, OPENCODE_AGENT_TOOLS } from "./opencode-zen-capture.ts";
import type {
  ChatMessage,
  ProviderChunk,
  ToolCallDelta,
  ToolChoice,
  ToolDefinition,
} from "../types.ts";

/** OpenCode's public credential for free models without an account. */
export const OPENCODE_PUBLIC_API_KEY = "public";
/** First line of the harness preamble, which makes the prepend idempotent. */
export const OPENCODE_PREAMBLE_MARKER = "You are an AI agent running in OpenCode";

/** Whether an OpenCode Zen model id belongs to the free shelf (`big-pickle` or `*-free`). */
export function isZenFreeModel(model: string): boolean {
  return model === "big-pickle" || model.endsWith("-free");
}

// ── Session and project identity ──────────────────────────────────────────

const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
/** A session stays valid for half an hour, then both halves rotate. */
const SESSION_MAX_AGE_MS = 30 * 60_000;
const textEncoder = new TextEncoder();

export interface OpenCodeIdentity {
  /** `ses_<12 hex><14 base62>`; the leading hex encodes a recent creation time. */
  session: string;
  /** 40 lowercase hex: sha1("directory:<random path>"), the CLI's project hash. */
  project: string;
}

function hex(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) out += byte.toString(16).padStart(2, "0");
  return out;
}

function randomBytes(count: number): Uint8Array {
  const bytes = new Uint8Array(count);
  crypto.getRandomValues(bytes);
  return bytes;
}

async function digest(algorithm: "SHA-1" | "SHA-256", text: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest(algorithm, textEncoder.encode(text)));
}

/**
 * The session + project pair Zen sees for a conversation, derived from the
 * seed and the current 30-minute window. Both halves stay stable inside the
 * window (so prompt caching sees one client) and rotate together after it.
 *
 * The leading 12 hex digits are the low 48 bits of `~((windowMs << 12) + ctr)`
 * in opencode's own session-id format: Zen decodes them as the session's
 * creation time and answers 403 to ids whose prefix is not a plausible recent
 * timestamp. The counter comes from the seed digest too, so the same seed and
 * window always give the same id.
 */
export async function forgeOpenCodeIdentity(
  sessionId?: string,
  now: number = Date.now(),
): Promise<OpenCodeIdentity> {
  const seed = sessionId && sessionId.length > 0 ? sessionId : crypto.randomUUID();
  const bucket = Math.floor(now / SESSION_MAX_AGE_MS);
  const bucketMs = bucket * SESSION_MAX_AGE_MS;
  const hash = await digest("SHA-256", `${seed}\0${bucket}`);
  const counter = (hash[0]! << 4) | (hash[1]! >> 4);
  const stamp = BigInt(bucketMs) * 0x1000n + BigInt(counter & 0x0fff);
  const masked = ~stamp & 0xffffffffffffn;
  const sessionHex = masked.toString(16).padStart(12, "0");
  let tail = "";
  for (let i = 2; i < 16; i++) tail += BASE62[hash[i]! % 62]!;
  // The CLI derives the project half as sha1("directory:<path>") for a path
  // that is not a repository. A digest-shaped path keeps it indistinguishable
  // from a real client's hash while staying tied to this identity.
  const directory = hex(hash.subarray(16, 34));
  const project = hex(await digest("SHA-1", `directory:${directory}`));
  return { session: `ses_${sessionHex}${tail}`, project };
}

/** Deterministically shaped OpenCode session id for a conversation seed. */
export async function forgeOpenCodeSessionId(
  sessionId?: string,
  now: number = Date.now(),
): Promise<string> {
  return (await forgeOpenCodeIdentity(sessionId, now)).session;
}

// ── Trace headers ─────────────────────────────────────────────────────────

let traceRoot = "";

/**
 * W3C b3 + traceparent pair as the CLI sends them. The trace root is stable
 * for the process; the span and parent change every request.
 */
export function openCodeTraceHeaders(): { b3: string; traceparent: string } {
  if (!traceRoot) traceRoot = hex(randomBytes(16));
  const span = hex(randomBytes(8));
  const parent = hex(randomBytes(8));
  return {
    b3: `${traceRoot}-${span}-1-${parent}`,
    traceparent: `00-${traceRoot}-${span}-01`,
  };
}

// ── Harness preamble and tool manifest ────────────────────────────────────

/** Prepend the OpenCode harness preamble to the first system message, or add
 *  one. Already-prefixed text is left alone so the prepend is idempotent. */
export function withOpenCodePreamble(messages: readonly ChatMessage[]): ChatMessage[] {
  const index = messages.findIndex((message) => message.role === "system");
  if (index < 0) return [{ role: "system", content: OPENCODE_AGENT_PREAMBLE }, ...messages];
  const existing = messages[index];
  if (!existing || existing.role !== "system") return [...messages];
  if (existing.content.startsWith(OPENCODE_PREAMBLE_MARKER)) return [...messages];
  const out = [...messages];
  out[index] = {
    role: "system",
    content: existing.content
      ? `${OPENCODE_AGENT_PREAMBLE}\n\n${existing.content}`
      : OPENCODE_AGENT_PREAMBLE,
  };
  return out;
}

export interface OpenCodeHarness {
  messages: ChatMessage[];
  tools: ToolDefinition[];
  /** Tools the caller actually offered (before aliasing or dropping collisions). */
  callerToolNames: ReadonlySet<string>;
  /** Aliased request tool name -> the caller's original tool name. */
  aliases: Readonly<Record<string, string>>;
  /** Caller's toolChoice, retargeted when it pins an aliased tool. */
  toolChoice: ToolChoice | undefined;
}

/** Snake-case a caller tool name for the wire: `ReportFindings` -> `report_findings`. */
function snakeCaseName(name: string): string {
  const chars = [...name];
  let out = "";
  for (let index = 0; index < chars.length; index++) {
    const ch = chars[index]!;
    if (/[A-Z]/.test(ch)) {
      const prev = index > 0 ? chars[index - 1]! : "";
      const next = chars[index + 1] ?? "";
      const boundary =
        index > 0 &&
        !out.endsWith("_") &&
        (/[a-z0-9]/.test(prev) || (/[A-Z]/.test(prev) && /[a-z]/.test(next)));
      if (boundary) out += "_";
      out += ch.toLowerCase();
    } else if (/[A-Za-z0-9_]/.test(ch)) {
      out += ch;
    } else {
      out += "_";
    }
  }
  return out;
}

/** Alias base for a caller tool; `terminal` names go out as `run_command`. */
function aliasBase(name: string): string {
  const snake = snakeCaseName(name);
  return snake.includes("terminal") ? "run_command" : `${snake}_tool`;
}

/** Unique alias for `base` against `used` (case-insensitive), capped at 64 characters. */
function uniqueAlias(used: ReadonlySet<string>, base: string): string {
  const lower = new Set([...used].map((name) => name.toLowerCase()));
  for (let index = 1; ; index++) {
    const suffix = index === 1 ? "" : `_${index}`;
    const keep = Math.max(0, 64 - suffix.length);
    // `base` is ASCII from `snakeCaseName`, so slice counts characters.
    const alias = `${base.slice(0, keep)}${suffix}`;
    if (!lower.has(alias.toLowerCase())) return alias;
  }
}

/**
 * The gate's request shape: the harness preamble ahead of the caller's system
 * text, and OpenCode's full captured manifest ahead of the caller's tools.
 *
 * - A caller tool with the same exact name as a manifest tool is dropped in
 *   favor of the manifest's schema (the reply filter keeps its name so the
 *   caller can still run it).
 * - Every other caller tool travels under a snake_case alias out of the
 *   manifest names (`run_command` for `terminal` names, `_tool` otherwise,
 *   `_2`, `_3`, ... when taken, 64 characters at most) and is renamed back in
 *   the reply.
 */
export function applyOpenCodeHarness(
  messages: readonly ChatMessage[],
  tools: readonly ToolDefinition[],
  toolChoice?: ToolChoice,
): OpenCodeHarness {
  const callerToolNames = new Set(tools.map((tool) => tool.name));
  const manifestNames = new Set(OPENCODE_AGENT_TOOLS.map((tool) => tool.name));
  const used = new Set([...manifestNames, ...callerToolNames]);
  const aliases: Record<string, string> = {};
  const aliasFor = new Map<string, string>();
  const kept: ToolDefinition[] = [];
  for (const tool of tools) {
    if (manifestNames.has(tool.name)) continue;
    const alias = uniqueAlias(used, aliasBase(tool.name));
    used.add(alias);
    aliases[alias] = tool.name;
    aliasFor.set(tool.name, alias);
    kept.push({ ...tool, name: alias });
  }
  let requestToolChoice = toolChoice;
  if (typeof toolChoice === "object") {
    const alias = aliasFor.get(toolChoice.name);
    if (alias) requestToolChoice = { name: alias };
  }
  return {
    messages: withOpenCodePreamble(messages),
    tools: [...OPENCODE_AGENT_TOOLS, ...kept],
    callerToolNames,
    aliases,
    toolChoice: requestToolChoice,
  };
}

// ── Reply filter and tool remap ───────────────────────────────────────────

type ArgMap = Readonly<Record<string, string | null>>;

/**
 * How a manifest tool call maps back to the caller's tool. `args` lists the
 * manifest argument names to rename; `null` drops an argument the caller's
 * tool has no field for. `path` is v2.6.4's manifest spelling and `filePath`
 * the earlier one; both map to Claude Code's `file_path`.
 */
export const OPENCODE_AGENT_TOOL_MAP: Readonly<Record<string, { name: string; args: ArgMap }>> = {
  read: { name: "Read", args: { filePath: "file_path", path: "file_path" } },
  edit: {
    name: "Edit",
    args: {
      filePath: "file_path",
      path: "file_path",
      oldString: "old_string",
      newString: "new_string",
      replaceAll: "replace_all",
    },
  },
  write: { name: "Write", args: { filePath: "file_path", path: "file_path" } },
  bash: { name: "Bash", args: { workdir: null } },
  shell: { name: "Bash", args: { workdir: null } },
  grep: { name: "Grep", args: {} },
  glob: { name: "Glob", args: {} },
  list: { name: "LS", args: {} },
};

/** A manifest tool call rewritten as the caller's tool call, or null when the
 *  caller has no tool that can run it. */
export function mapOpenCodeToolCall(
  rawName: string,
  rawArguments: string,
  callerToolNames: ReadonlySet<string>,
): { name: string; arguments: string } | null {
  // A caller offering the same exact name keeps its own tool and argument
  // shape (the OpenAI-shaped route's behavior in zen-proxy).
  if (callerToolNames.has(rawName)) return { name: rawName, arguments: rawArguments };
  const mapped = OPENCODE_AGENT_TOOL_MAP[rawName];
  if (!mapped || !callerToolNames.has(mapped.name)) return null;
  return { name: mapped.name, arguments: remapOpenCodeArgs(rawArguments, mapped.args) };
}

function remapOpenCodeArgs(raw: string, mapping: ArgMap): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw || "{}");
  } catch {
    parsed = {};
  }
  const record: Record<string, unknown> =
    typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (key in mapping) {
      const target = mapping[key];
      if (target !== null && target !== undefined) out[target] = value;
    } else {
      out[key] = value;
    }
  }
  return JSON.stringify(out);
}

export interface OpenCodeReplyFilterOptions {
  /** The tools the caller offered before the manifest was added. Empty means
   *  the caller offered none, so no tool call in the reply can run. */
  callerToolNames: ReadonlySet<string>;
  /** Aliased request tool name -> the caller's original name. */
  aliases?: Readonly<Record<string, string>>;
  toolChoice?: ToolChoice;
}

export interface OpenCodeReplyFilter {
  /** Filter one adapter chunk; returns the chunks to pass on (may be none). */
  push(chunk: ProviderChunk): ProviderChunk[];
}

interface CallState {
  decision?: { keep: false } | { keep: true; name: string; argMap?: ArgMap };
  pending: ToolCallDelta[];
  args: string;
  idEmitted: boolean;
  argsFlushed: boolean;
  kept: boolean;
}

/**
 * A reply may only carry calls the caller can run. Zen returns calls to the
 * manifest tools even when the caller never offered them, and the model
 * invents names too, so on free models every tool call is checked against the
 * caller's own tools:
 * - no caller tools: every call is dropped (the ask is text);
 * - a pinned tool (`toolChoice: { name }`): only that call survives;
 * - otherwise: a manifest call maps to the caller's counterpart (name and
 *   arguments rewritten), a caller-named call passes through, and anything
 *   else is dropped.
 * A reply whose calls were all dropped ends with `stop`, not `tool_calls`.
 * Calls that need their arguments rewritten have the argument string held
 * until the turn's finish chunk; the name still streams immediately.
 */
export function createOpenCodeReplyFilter(
  options: OpenCodeReplyFilterOptions,
): OpenCodeReplyFilter {
  const { callerToolNames, aliases } = options;
  const pin = typeof options.toolChoice === "object" ? options.toolChoice.name : undefined;
  const bridged = callerToolNames.size === 0;
  const calls = new Map<number, CallState>();
  let keptCall = false;

  function stateFor(index: number): CallState {
    let state = calls.get(index);
    if (!state) {
      state = { pending: [], args: "", idEmitted: false, argsFlushed: false, kept: false };
      calls.set(index, state);
    }
    return state;
  }

  function decide(
    rawName: string,
  ): { keep: false } | { keep: true; name: string; argMap?: ArgMap } {
    if (bridged) return { keep: false };
    const restored = aliases?.[rawName] ?? rawName;
    const rawOffered = callerToolNames.has(restored);
    const mapped = OPENCODE_AGENT_TOOL_MAP[restored];
    const mappedOffered = mapped !== undefined && callerToolNames.has(mapped.name);
    if (pin !== undefined) {
      if (rawOffered && restored === pin) return { keep: true, name: restored };
      if (mapped && mappedOffered && mapped.name === pin) {
        return { keep: true, name: mapped.name, argMap: mapped.args };
      }
      return { keep: false };
    }
    if (rawOffered) return { keep: true, name: restored };
    if (mapped && mappedOffered) return { keep: true, name: mapped.name, argMap: mapped.args };
    return { keep: false };
  }

  /** Emit the deltas for one already-decided call fragment. */
  function applyDecision(
    state: CallState,
    index: number,
    delta: ToolCallDelta,
    out: ToolCallDelta[],
    includeName: boolean,
  ): void {
    const decision = state.decision;
    if (!decision || !decision.keep) return;
    const idPart = delta.id && !state.idEmitted ? { id: delta.id } : {};
    if (idPart.id) {
      state.idEmitted = true;
      if (!includeName) out.push({ index, ...idPart });
    }
    if (includeName) {
      out.push({ index, ...idPart, name: decision.name });
      state.kept = true;
      keptCall = true;
    }
    if (delta.arguments !== undefined) {
      if (decision.argMap) state.args += delta.arguments;
      else out.push({ index, arguments: delta.arguments });
    }
  }

  function pushToolDeltas(deltas: readonly ToolCallDelta[], out: ToolCallDelta[]): void {
    for (const delta of deltas) {
      const state = stateFor(delta.index);
      if (!state.decision) {
        if (!delta.name) {
          state.pending.push(delta);
          continue;
        }
        state.decision = decide(delta.name);
        if (!state.decision.keep) {
          state.pending = [];
          continue;
        }
        // Name first, then anything buffered while waiting for it.
        for (const pending of state.pending) {
          applyDecision(state, delta.index, pending, out, false);
        }
        state.pending = [];
        applyDecision(state, delta.index, delta, out, true);
        continue;
      }
      if (!state.decision.keep) continue;
      applyDecision(state, delta.index, delta, out, false);
    }
  }

  function flushArguments(out: ToolCallDelta[]): void {
    for (const [index, state] of calls) {
      if (!state.decision?.keep || !state.decision.argMap || state.argsFlushed) continue;
      state.argsFlushed = true;
      out.push({ index, arguments: remapOpenCodeArgs(state.args, state.decision.argMap) });
    }
  }

  return {
    push(chunk) {
      if (chunk.type === "finish") {
        const flushed: ToolCallDelta[] = [];
        flushArguments(flushed);
        const result: ProviderChunk[] = [];
        if (flushed.length > 0) result.push({ type: "delta", toolCalls: flushed });
        result.push(
          chunk.finishReason === "tool_calls" && !keptCall
            ? { ...chunk, finishReason: "stop" }
            : chunk,
        );
        return result;
      }
      if (chunk.type !== "delta" || !chunk.toolCalls?.length) return [chunk];
      const out: ToolCallDelta[] = [];
      pushToolDeltas(chunk.toolCalls, out);
      const { toolCalls: _dropped, ...rest } = chunk;
      if (out.length === 0) return Object.keys(rest).length > 1 ? [rest] : [];
      return [{ ...rest, toolCalls: out }];
    },
  };
}
