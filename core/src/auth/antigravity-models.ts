import { classifyHttp, isTransportFailure, ProviderError } from "../errors.ts";
import {
  ANTIGRAVITY_DAILY_API,
  ANTIGRAVITY_PROD_API,
  antigravityHeaders,
} from "../providers/antigravity.ts";
import { asRecord, authFetch, num, str, webUrl, type AuthHost, type Credential } from "./oauth.ts";

/** One agent model returned by Google Antigravity's Cloud Code Assist catalog. */
export interface AntigravityModel {
  id: string;
  name?: string;
  contextLength?: number;
}

export interface AntigravityModelsOptions extends Pick<AuthHost, "fetchImpl" | "timeoutMs"> {
  /** Overrides the Cloud Code Assist host. When omitted, tries daily then prod. */
  baseUrl?: string;
  signal?: AbortSignal;
}

const FALLBACK_STATUSES = new Set([403, 404, 500, 502, 503, 504]);

/**
 * Fetch the signed-in Google Antigravity account's live agent model list from
 * `v1internal:fetchAvailableModels`. Never falls back to static model ids.
 *
 * Hosts that cannot set `User-Agent` on `fetch` (such as Chromium MV3 service
 * workers) must stamp `ANTIGRAVITY_USER_AGENT` before calling this so Cloud
 * Code Assist returns the full agent model catalog.
 */
export async function listAntigravityModels(
  credential: Pick<Credential, "accessToken" | "projectId">,
  options: AntigravityModelsOptions = {},
): Promise<AntigravityModel[]> {
  let bases: readonly string[];
  if (options.baseUrl !== undefined) {
    const base = webUrl(options.baseUrl);
    if (!base) throw new TypeError("The Antigravity model list needs an http(s) base URL.");
    bases = [base.replace(/\/+$/, "")];
  } else {
    bases = [ANTIGRAVITY_DAILY_API, ANTIGRAVITY_PROD_API];
  }

  let lastError: unknown;
  for (let i = 0; i < bases.length; i++) {
    const base = bases[i]!;
    const hasNext = i + 1 < bases.length;
    try {
      const response = await authFetch(options, `${base}/v1internal:fetchAvailableModels`, {
        method: "POST",
        redirect: "error",
        signal: options.signal,
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          Authorization: `Bearer ${credential.accessToken}`,
          ...antigravityHeaders(),
        },
        body: JSON.stringify(credential.projectId ? { project: credential.projectId } : {}),
      });
      const text = await response.text();
      if (!response.ok) {
        const error = new ProviderError(
          "antigravity",
          classifyHttp(response.status, text),
          `Antigravity refused the model list request (HTTP ${response.status}).`,
          { status: response.status, body: text.slice(0, 2_000) },
        );
        if (hasNext && FALLBACK_STATUSES.has(response.status)) {
          lastError = error;
          continue;
        }
        throw error;
      }
      return parseAntigravityModels(text);
    } catch (error) {
      if (options.signal?.aborted) throw error;
      if (hasNext && isTransportFailure(error)) {
        lastError = error;
        continue;
      }
      throw error;
    }
  }
  throw lastError;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Gemini generations below 3.5 (and the unversioned aliases) are hidden from the
 *  listing in favor of the current line; a configured id still works. */
function isOldGemini(id: string): boolean {
  if (id === "gemini-pro-agent") return true;
  const match = /^gemini-(\d+(?:\.\d+)?)/.exec(id);
  return match !== null && Number.parseFloat(match[1]!) < 3.5;
}

/** A backend placeholder for a model the account can't use (`*-disabled`). */
function isDisabledPlaceholder(id: string, meta: Record<string, unknown>): boolean {
  return id.endsWith("-disabled") || meta.disabled === true;
}

function parseAntigravityModels(text: string): AntigravityModel[] {
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    throw invalidCatalog();
  }
  if (!isPlainObject(payload)) throw invalidCatalog();
  const models = payload.models;
  const sorts = payload.agentModelSorts;
  if (!isPlainObject(models) || !Array.isArray(sorts)) throw invalidCatalog();

  const candidates: string[] = [];
  for (const sort of sorts) {
    const groups = asRecord(sort).groups;
    if (!Array.isArray(groups)) continue;
    for (const group of groups) {
      const ids = asRecord(group).modelIds;
      if (!Array.isArray(ids)) continue;
      for (const rawId of ids) {
        const id = str(rawId)?.trim();
        if (id) candidates.push(id);
      }
    }
  }
  // `tieredModelIds` lists routing aliases (`gemini-3.8-flash-tiered`, ...)
  // that can be missing from the sort groups.
  const tiered = payload.tieredModelIds;
  if (isPlainObject(tiered)) {
    for (const list of Object.values(tiered)) {
      if (!Array.isArray(list)) continue;
      for (const rawId of list) {
        const id = str(rawId)?.trim();
        if (id) candidates.push(id);
      }
    }
  }

  const seen = new Set<string>();
  const out: AntigravityModel[] = [];
  for (const id of candidates) {
    if (seen.has(id) || !Object.hasOwn(models, id)) continue;
    seen.add(id);
    const meta = asRecord(models[id]);
    if (isDisabledPlaceholder(id, meta) || isOldGemini(id)) continue;
    const displayName = str(meta.displayName)?.trim();
    const maxTokens = num(meta.maxTokens);
    out.push({
      id,
      ...(displayName && displayName !== id ? { name: displayName } : {}),
      ...(maxTokens !== undefined && Number.isSafeInteger(maxTokens) && maxTokens > 0
        ? { contextLength: maxTokens }
        : {}),
    });
  }
  return out;
}

function invalidCatalog(): ProviderError {
  return new ProviderError(
    "antigravity",
    "invalid",
    "Antigravity returned an invalid model list. Fetch the list again.",
    { code: "models_response_invalid" },
  );
}
