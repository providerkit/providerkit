/**
 * Shared wire constants and helpers for Google Antigravity (Cloud Code Assist).
 * Kept free of adapter code so `@providerkit/core/auth` can use them without
 * pulling the Gemini streaming adapter into auth-only bundles.
 *
 * The client identity mirrors badrisnarayanan/antigravity-claude-proxy
 * (2026-12, commit 8949260): Cloud Code gates newer Gemini models (for example
 * `gemini-4-argon-*`) on the Antigravity Hub User-Agent and classifies some
 * system-instruction text, so the header and prompt shapes here are part of
 * the wire contract, not cosmetics.
 */
export const ANTIGRAVITY_DAILY_API = "https://daily-cloudcode-pa.googleapis.com";
export const ANTIGRAVITY_PROD_API = "https://cloudcode-pa.googleapis.com";

/** Antigravity Hub ideVersion the fallback User-Agent carries. */
export const ANTIGRAVITY_HUB_VERSION = "2.32.0";
/** `X-Client-Version` the fallback sends (product.json "version" in the desktop app). */
export const ANTIGRAVITY_CLIENT_VERSION = "1.110.0";
export const ANTIGRAVITY_GOOG_API_CLIENT = "gl-node/18.18.2 fire/0.8.6 grpc/1.10.x";

/** Cloud Code's placeholder signature for a replayed function call whose real
 *  thought signature was never captured. Sending no signature on a Gemini 3+
 *  call is a 400 ("missing thought signature"). */
export const ANTIGRAVITY_SKIP_SIGNATURE = "skip_thought_signature_validator";

/**
 * The Antigravity Hub User-Agent every Cloud Code Assist call carries:
 * `antigravity/hub/<version> <os>/<arch>`. The legacy `antigravity/ide/...` and
 * `antigravity/cli/...` formats hide newer models from `fetchAvailableModels`
 * and answer 404 on generation.
 *
 * `core/src` has no OS API (no Node built-ins, so MV3, Workers and Deno keep
 * working), so the platform part is fixed. Hosts can set their own through
 * `headers` (or stamp it in an extension that cannot set `User-Agent`).
 */
export const ANTIGRAVITY_USER_AGENT = `antigravity/hub/${ANTIGRAVITY_HUB_VERSION} darwin/arm64`;

/** The minimal Antigravity identity instruction (CLIProxyAPI / the official client). */
export const ANTIGRAVITY_SYSTEM_INSTRUCTION =
  "You are Antigravity, a powerful agentic AI coding assistant designed by the Google Deepmind team working on Advanced Agentic Coding.You are pair programming with a USER to solve their coding task. The task may require creating a new codebase, modifying or debugging an existing codebase, or simply answering a question.**Absolute paths only****Proactiveness**";

/** Project id the reference client falls back to when onboarding discovers none. */
export const ANTIGRAVITY_DEFAULT_PROJECT_ID = "rising-fact-p41fc";

/**
 * Cloud Code `ClientMetadata` for `loadCodeAssist` / `onboardUser`: the
 * protobuf enum numbers, not names (`ideType` 9 = ANTIGRAVITY, `pluginType` 2
 * = GEMINI, `platform` 2 = darwin/arm64, matching the fallback User-Agent).
 */
export const ANTIGRAVITY_CLIENT_METADATA = {
  ideType: 9,
  platform: 2,
  pluginType: 2,
} as const;

/** Strip an optional `antigravity/` prefix from a discovered Cloud Code Assist wire model id. */
export function resolveAntigravityWireModel(model: string): string {
  return model.replace(/^antigravity\//, "");
}

/**
 * The User-Agent Cloud Code Assist expects for a model. One Hub User-Agent
 * serves every model now; the argument is kept for hosts that already pass the
 * model and for `@providerkit/core/auth`'s model catalog.
 */
export function antigravityUserAgent(_model?: string): string {
  return ANTIGRAVITY_USER_AGENT;
}

/**
 * Identity headers every Cloud Code Assist call carries (model calls, model
 * list, `loadCodeAssist`, `onboardUser`), plus the machine session id when a
 * generation call has one. Authorization and Content-Type stay with the caller.
 */
export function antigravityHeaders(sessionId?: string): Record<string, string> {
  return {
    "User-Agent": ANTIGRAVITY_USER_AGENT,
    "X-Client-Name": "antigravity",
    "X-Client-Version": ANTIGRAVITY_CLIENT_VERSION,
    "x-goog-api-client": ANTIGRAVITY_GOOG_API_CLIENT,
    ...(sessionId ? { "X-Machine-Session-Id": sessionId } : {}),
  };
}

// Claude Code injects a billing pseudo-header into its system prompt one line
// at a time; cloudcode-pa answers any request containing it with an opaque 429
// RESOURCE_EXHAUSTED even when quota remains.
const BILLING_HEADER_LINE = /^x-anthropic-billing-header:[^\n]*\n?/gim;

/** Remove billing pseudo-header lines from system prompt text. */
export function stripAntigravityBillingHeader(text: string): string {
  if (!/x-anthropic-billing-header:/i.test(text)) return text;
  return text.replace(BILLING_HEADER_LINE, "").trim();
}

// cloudcode-pa answers an opaque 429 RESOURCE_EXHAUSTED when the system prompt
// names a known third-party AI product (Claude Code, Anthropic, Hermes). Match
// whole words, case-sensitive, so identifiers that merely contain a term
// (convertAnthropicToGoogle) and lower-case header names stay intact. The bare
// word "Claude" is deliberately left alone: it is legitimate in model
// self-descriptions once the two names above are neutralized.
const CLIENT_IDENTITY_SCRUB: ReadonlyArray<readonly [string, string]> = [
  ["Nous Research", "the assistant team"],
  ["Hermes Agent", "the assistant"],
  ["Hermes", "the assistant"],
  ["Claude Code", "the assistant"],
  ["Anthropic", "the vendor"],
];

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const CLIENT_IDENTITY_RULES = CLIENT_IDENTITY_SCRUB.map(
  ([term, replacement]) => [new RegExp(`\\b${escapeRegExp(term)}\\b`, "g"), replacement] as const,
);

/** Neutralize the caller product's name in a system prompt sent to Antigravity. */
export function scrubAntigravityClientIdentity(text: string): string {
  let out = text;
  for (const [pattern, replacement] of CLIENT_IDENTITY_RULES) {
    out = out.replace(pattern, () => replacement);
  }
  return out;
}

/** Strip the billing header, then neutralize client identity, as Antigravity expects. */
export function prepareAntigravitySystemText(text: string): string {
  return scrubAntigravityClientIdentity(stripAntigravityBillingHeader(text));
}

/** Deterministic Antigravity session id (`-<uint64>`), matching cc-proxy. */
export async function antigravitySessionId(sessionId?: string): Promise<string> {
  const seed = sessionId && sessionId.length > 0 ? sessionId : crypto.randomUUID();
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(seed)),
  );
  const view = new DataView(digest.buffer, digest.byteOffset, 8);
  const masked = view.getBigUint64(0, false) & 0x7fffffffffffffffn;
  return `-${masked.toString()}`;
}
