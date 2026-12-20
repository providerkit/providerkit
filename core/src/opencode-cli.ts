/**
 * The User-Agent the OpenCode CLI sends (captured from OpenCode v2.6.4).
 * Zen's free-tier gate and OpenCode Console both read it to tell which client
 * a request comes from, so the wire, model discovery and Console sign-in share
 * one value.
 */
export const OPENCODE_CLI_USER_AGENT = "opencode/latest/2.6.4/cli";
