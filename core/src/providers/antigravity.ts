/**
 * Shared wire constants and helpers for Google Antigravity (Cloud Code Assist).
 * Kept free of adapter code so `@providerkit/core/auth` can use them without
 * pulling the Gemini streaming adapter into auth-only bundles.
 */
export const ANTIGRAVITY_DAILY_API = "https://daily-cloudcode-pa.googleapis.com";
export const ANTIGRAVITY_PROD_API = "https://cloudcode-pa.googleapis.com";
export const ANTIGRAVITY_IDE_USER_AGENT =
  "antigravity/ide/2.5.5 (os_type=windows; arch=amd64; aidev_client; auth_method=oauth)";
export const ANTIGRAVITY_CLI_USER_AGENT =
  "antigravity/cli/1.3.4 (os_type=darwin; arch=arm64; aidev_client; auth_method=oauth)";

/** Strip an optional `antigravity/` prefix from a discovered Cloud Code Assist wire model id. */
export function resolveAntigravityWireModel(model: string): string {
  return model.replace(/^antigravity\//, "");
}

/**
 * The User-Agent Cloud Code Assist expects for a model: `gemini-*-argon*` models are served to
 * the Antigravity CLI, every other model to the IDE. Exported for hosts that cannot set the
 * header on `fetch` (Chromium ignores it) and stamp it another way.
 */
export function antigravityUserAgent(model: string): string {
  const wire = resolveAntigravityWireModel(model);
  return wire.startsWith("gemini-") && wire.split("-").includes("argon")
    ? ANTIGRAVITY_CLI_USER_AGENT
    : ANTIGRAVITY_IDE_USER_AGENT;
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
