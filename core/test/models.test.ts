import { describe, expect, it, vi } from "vitest";
import { listAntigravityModels } from "../src/auth/index.ts";
import {
  ANTIGRAVITY_USER_AGENT,
  listModels,
  OPENCODE_CLI_USER_AGENT,
  type ProviderPresetId,
} from "../src/index.ts";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const hang: typeof fetch = (_input, init) =>
  new Promise((_resolve, reject) => {
    const signal = init?.signal;
    if (!signal) throw new Error("Expected a request deadline.");
    signal.throwIfAborted();
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });

describe("listAntigravityModels", () => {
  const credential = { accessToken: "ya29.tok", projectId: "cca-proj-1" };

  it("posts to Cloud Code Assist with the Hub user agent, client headers, project id and no redirects", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      json({
        models: {
          "gemini-4-argon-high": { displayName: "Gemini 4 Argon", maxTokens: 1_048_576 },
          "claude-opus-5-5-high": { displayName: "Claude Opus 5.5", maxTokens: 200_000 },
          tab_flash_lite_preview: { displayName: "Tab Flash Lite" },
        },
        agentModelSorts: [
          {
            groups: [
              { modelIds: ["gemini-4-argon-high", "missing-id"] },
              { modelIds: ["claude-opus-5-5-high", "gemini-4-argon-high"] },
            ],
          },
        ],
      }),
    );

    const models = await listAntigravityModels(credential, { fetchImpl });
    expect(models).toEqual([
      { id: "gemini-4-argon-high", name: "Gemini 4 Argon", contextLength: 1_048_576 },
      { id: "claude-opus-5-5-high", name: "Claude Opus 5.5", contextLength: 200_000 },
    ]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe("https://daily-cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels");
    expect(init?.method).toBe("POST");
    expect(init?.redirect).toBe("error");
    expect(JSON.parse(String(init?.body))).toEqual({ project: "cca-proj-1" });
    const headers = new Headers(init?.headers);
    expect(headers.get("authorization")).toBe("Bearer ya29.tok");
    expect(headers.get("user-agent")).toBe(ANTIGRAVITY_USER_AGENT);
    expect(headers.get("x-client-name")).toBe("antigravity");
    expect(headers.get("x-client-version")).toBe("1.110.0");
    expect(headers.get("x-goog-api-client")).toContain("gl-node/");
  });

  it("includes tiered aliases and hides disabled placeholders and old Gemini generations", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      json({
        models: {
          "gemini-4-argon-high": { displayName: "Gemini 4 Argon" },
          "gemini-3.8-flash-tiered": { displayName: "Gemini 3.8 Flash Tiered" },
          "gemini-3.5-flash": {},
          "gemini-2.5-flash": {},
          "gemini-pro-agent": {},
          "gemini-4-argon-disabled": {},
          "claude-opus-5-5-high": { disabled: true },
        },
        agentModelSorts: [
          {
            groups: [
              {
                modelIds: [
                  "gemini-4-argon-high",
                  "gemini-3.5-flash",
                  "gemini-2.5-flash",
                  "gemini-pro-agent",
                  "gemini-4-argon-disabled",
                ],
              },
            ],
          },
        ],
        tieredModelIds: {
          free: ["gemini-3.8-flash-tiered", "claude-opus-5-5-high"],
        },
      }),
    );

    expect(await listAntigravityModels(credential, { fetchImpl })).toEqual([
      { id: "gemini-4-argon-high", name: "Gemini 4 Argon" },
      { id: "gemini-3.5-flash" },
      { id: "gemini-3.8-flash-tiered", name: "Gemini 3.8 Flash Tiered" },
    ]);
  });

  it("falls back from daily to prod on 404, 503 or transport failure, and never on 401", async () => {
    const okPayload = {
      models: { "gemini-3.8-flash-medium": {} },
      agentModelSorts: [{ groups: [{ modelIds: ["gemini-3.8-flash-medium"] }] }],
    };

    const on503 = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("down", { status: 503 }))
      .mockResolvedValueOnce(json(okPayload));
    expect(await listAntigravityModels(credential, { fetchImpl: on503 })).toEqual([
      { id: "gemini-3.8-flash-medium" },
    ]);
    expect(on503.mock.calls.map(([u]) => String(u))).toEqual([
      "https://daily-cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels",
      "https://cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels",
    ]);

    const onNetwork = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockResolvedValueOnce(json(okPayload));
    expect(await listAntigravityModels(credential, { fetchImpl: onNetwork })).toHaveLength(1);
    expect(onNetwork).toHaveBeenCalledTimes(2);

    const onRedirect = vi.fn<typeof fetch>().mockRejectedValue(new TypeError("Redirect refused"));
    await expect(listAntigravityModels(credential, { fetchImpl: onRedirect })).rejects.toThrow(
      /Redirect refused/,
    );
    expect(onRedirect).toHaveBeenCalledTimes(1);

    const on401 = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response('{"error":"expired"}', { status: 401 }));
    await expect(listAntigravityModels(credential, { fetchImpl: on401 })).rejects.toMatchObject({
      provider: "antigravity",
      kind: "auth",
      status: 401,
    });
    expect(on401).toHaveBeenCalledTimes(1);
  });

  it.each([
    null,
    {},
    [],
    { models: {} },
    { agentModelSorts: [] },
    { models: [], agentModelSorts: [] },
  ])("rejects a malformed catalog instead of falling back: %j", async (body) => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(json(body));
    await expect(listAntigravityModels(credential, { fetchImpl })).rejects.toMatchObject({
      provider: "antigravity",
      kind: "invalid",
      code: "models_response_invalid",
    });
  });

  it("preserves caller cancellation without falling back to prod", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(hang);
    const controller = new AbortController();
    const reason = new DOMException("Stopped", "AbortError");
    const pending = listAntigravityModels(credential, { fetchImpl, signal: controller.signal });
    controller.abort(reason);
    await expect(pending).rejects.toBe(reason);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe("listModels", () => {
  it("delegates chatgpt and antigravity presets to their native catalog endpoints", async () => {
    const chatgptFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json({ version: "1.2.3" }))
      .mockResolvedValueOnce(
        json({ models: [{ slug: "gpt-6-sol", visibility: "list", priority: 1 }] }),
      );
    expect(
      await listModels({
        preset: "chatgpt",
        apiKey: "tok",
        chatgptAccountId: "acct-1",
        fetchImpl: chatgptFetch,
      }),
    ).toEqual([{ id: "gpt-6-sol", priority: 1 }]);
    expect(String(chatgptFetch.mock.calls[1]![0])).toContain(
      "/backend-api/codex/models?client_version=1.2.3",
    );

    const agFetch = vi.fn<typeof fetch>().mockResolvedValue(
      json({
        models: { "gemini-4-argon-high": { displayName: "Gemini 4 Argon" } },
        agentModelSorts: [{ groups: [{ modelIds: ["gemini-4-argon-high"] }] }],
      }),
    );
    expect(
      await listModels({
        preset: "antigravity",
        apiKey: "tok",
        projectId: "proj-1",
        fetchImpl: agFetch,
      }),
    ).toEqual([{ id: "gemini-4-argon-high", name: "Gemini 4 Argon" }]);
    expect(String(agFetch.mock.calls[0]![0])).toContain("/v1internal:fetchAvailableModels");
  });

  it("paginates Anthropic keyed and Claude OAuth model lists with the right auth and beta headers", async () => {
    const keyed = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        json({
          data: [
            {
              id: "claude-sonnet-5",
              display_name: "Claude Sonnet 5",
              created_at: "2026-06-01T00:00:00Z",
            },
          ],
          has_more: true,
          last_id: "claude-sonnet-5",
        }),
      )
      .mockResolvedValueOnce(
        json({
          data: [{ id: "claude-opus-5", display_name: "Claude Opus 5" }],
          has_more: false,
        }),
      );

    const models = await listModels({
      preset: "anthropic",
      apiKey: "sk-ant-1",
      fetchImpl: keyed,
    });
    expect(models).toEqual([
      {
        id: "claude-sonnet-5",
        name: "Claude Sonnet 5",
        created: Date.parse("2026-06-01T00:00:00Z"),
      },
      { id: "claude-opus-5", name: "Claude Opus 5" },
    ]);
    expect(String(keyed.mock.calls[0]![0])).toBe("https://api.anthropic.com/v1/models?limit=1000");
    expect(String(keyed.mock.calls[1]![0])).toBe(
      "https://api.anthropic.com/v1/models?limit=1000&after_id=claude-sonnet-5",
    );
    const firstHeaders = new Headers(keyed.mock.calls[0]![1]?.headers);
    expect(firstHeaders.get("x-api-key")).toBe("sk-ant-1");
    expect(firstHeaders.get("anthropic-version")).toBe("2023-06-01");
    expect(keyed.mock.calls[0]![1]?.redirect).toBe("error");

    const oauth = vi
      .fn<typeof fetch>()
      .mockResolvedValue(json({ data: [{ id: "claude-sonnet-5" }], has_more: false }));
    await listModels({ preset: "claude", apiKey: "oauth-tok", fetchImpl: oauth });
    const oauthHeaders = new Headers(oauth.mock.calls[0]![1]?.headers);
    expect(oauthHeaders.get("authorization")).toBe("Bearer oauth-tok");
    expect(oauthHeaders.get("x-api-key")).toBeNull();
    expect(oauthHeaders.get("anthropic-beta")).toContain("oauth-2025-04-20");
  });

  it("paginates native Gemini models and filters by generateContent and modality", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        json({
          models: [
            {
              name: "models/gemini-3.8-flash",
              displayName: "Gemini 3.8 Flash",
              inputTokenLimit: 1_048_576,
              supportedGenerationMethods: ["generateContent"],
            },
            {
              name: "models/gemini-embedding-001",
              supportedGenerationMethods: ["embedContent"],
            },
            {
              name: "models/gemini-3.8-flash-tts",
              displayName: "Gemini 3.8 Flash TTS",
              supportedGenerationMethods: ["generateContent"],
            },
          ],
          nextPageToken: "page-2",
        }),
      )
      .mockResolvedValueOnce(
        json({
          models: [
            {
              name: "models/gemini-3.8-flash-lite-tts",
              supportedGenerationMethods: ["generateContent"],
            },
          ],
        }),
      );

    const chat = await listModels({ preset: "google", apiKey: "AIza-1", fetchImpl });
    expect(chat).toEqual([
      { id: "gemini-3.8-flash", name: "Gemini 3.8 Flash", contextLength: 1_048_576 },
    ]);
    expect(String(fetchImpl.mock.calls[0]![0])).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000",
    );
    expect(String(fetchImpl.mock.calls[1]![0])).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000&pageToken=page-2",
    );
    expect(new Headers(fetchImpl.mock.calls[0]![1]?.headers).get("x-goog-api-key")).toBe("AIza-1");

    const speechFetch = vi.fn<typeof fetch>().mockResolvedValue(
      json({
        models: [
          { name: "models/gemini-3.8-flash", supportedGenerationMethods: ["generateContent"] },
          {
            name: "models/gemini-3.8-flash-tts",
            displayName: "Gemini 3.8 Flash TTS",
            supportedGenerationMethods: ["generateContent"],
          },
          {
            name: "models/gemini-3.8-flash-lite-tts",
            supportedGenerationMethods: ["generateContent"],
          },
        ],
      }),
    );
    expect(
      await listModels({
        preset: "google",
        apiKey: "AIza-1",
        modality: "speech",
        fetchImpl: speechFetch,
      }),
    ).toEqual([
      { id: "gemini-3.8-flash-tts", name: "Gemini 3.8 Flash TTS" },
      { id: "gemini-3.8-flash-lite-tts" },
    ]);
  });

  it("filters OpenAI mixed catalogs by modality and queries OpenRouter speech", async () => {
    const openaiFetch = vi.fn<typeof fetch>().mockImplementation(async () =>
      json({
        data: [
          { id: "gpt-5.6-sol", created: 1_750_000_000 },
          { id: "text-embedding-3-large" },
          { id: "gpt-4o-mini-tts" },
          { id: "whisper-1" },
        ],
      }),
    );
    expect(await listModels({ preset: "openai", apiKey: "sk-1", fetchImpl: openaiFetch })).toEqual([
      { id: "gpt-5.6-sol", created: 1_750_000_000_000 },
    ]);
    expect(
      await listModels({
        preset: "openai",
        apiKey: "sk-1",
        modality: "speech",
        fetchImpl: openaiFetch,
      }),
    ).toEqual([{ id: "gpt-4o-mini-tts" }]);
    expect(
      await listModels({
        preset: "openai",
        apiKey: "sk-1",
        modality: "all",
        fetchImpl: openaiFetch,
      }),
    ).toHaveLength(4);

    const orFetch = vi.fn<typeof fetch>().mockResolvedValue(
      json({
        data: [{ id: "elevenlabs/eleven-flash-v2.5", name: "Eleven Flash v2.5" }],
      }),
    );
    expect(
      await listModels({
        preset: "openrouter",
        apiKey: "sk-or-1",
        modality: "speech",
        fetchImpl: orFetch,
      }),
    ).toEqual([{ id: "elevenlabs/eleven-flash-v2.5", name: "Eleven Flash v2.5" }]);
    expect(String(orFetch.mock.calls[0]![0])).toBe(
      "https://openrouter.ai/api/v1/models?output_modalities=speech",
    );
  });

  it("uses unversioned /models for Copilot, DeepInfra and google-openai, and applies Copilot policy filters", async () => {
    const copilotFetch = vi.fn<typeof fetch>().mockResolvedValue(
      json({
        data: [
          {
            id: "gpt-5.6-sol",
            model_picker_enabled: true,
            policy: { state: "enabled" },
            capabilities: { supports: { tool_calls: true } },
          },
          {
            id: "disabled-model",
            model_picker_enabled: true,
            policy: { state: "disabled" },
            capabilities: { supports: { tool_calls: true } },
          },
          {
            id: "no-tools",
            model_picker_enabled: true,
            policy: { state: "enabled" },
            capabilities: { supports: { tool_calls: false } },
          },
        ],
      }),
    );
    expect(
      await listModels({
        preset: "github-copilot",
        baseUrl: "https://api.business.githubcopilot.com",
        apiKey: "ghu_tok",
        fetchImpl: copilotFetch,
      }),
    ).toEqual([{ id: "gpt-5.6-sol" }]);
    expect(String(copilotFetch.mock.calls[0]![0])).toBe(
      "https://api.business.githubcopilot.com/models",
    );
    expect(new Headers(copilotFetch.mock.calls[0]![1]?.headers).get("copilot-integration-id")).toBe(
      "vscode-chat",
    );

    const googleOpenAi = vi
      .fn<typeof fetch>()
      .mockResolvedValue(json({ data: [{ id: "gemini-3.8-flash" }] }));
    await listModels({ preset: "google-openai", apiKey: "k", fetchImpl: googleOpenAi });
    expect(String(googleOpenAi.mock.calls[0]![0])).toBe(
      "https://generativelanguage.googleapis.com/v1beta/openai/models",
    );

    const deepinfra = vi.fn<typeof fetch>().mockResolvedValue(json({ data: [{ id: "m1" }] }));
    await listModels({ preset: "deepinfra", apiKey: "k", fetchImpl: deepinfra });
    expect(String(deepinfra.mock.calls[0]![0])).toBe("https://api.deepinfra.com/v1/openai/models");
  });

  it("reads Zen's catalog with the CLI User-Agent and drops non-chat metadata entries", async () => {
    const seen: { url: string; headers: Headers }[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      seen.push({ url: String(input), headers: new Headers(init?.headers) });
      return json({
        data: [
          {
            id: "big-pickle",
            type: "chat",
            recommended_api: "chat-completions",
            name: "Big Pickle",
            created: 1797772601,
            limit: { context: 200_000 },
          },
          { id: "subq-savant-1.4-free", type: "chat", recommended_api: "responses" },
          { id: "jev-1.13-free", type: "decision", recommended_api: "systemone" },
          { id: "gpt-image-2.5-sunburst", type: "image", recommended_api: "images" },
          { id: "grok-voice-tts-1.0", type: "speech", recommended_api: "speech" },
        ],
      });
    };
    const models = await listModels({ preset: "opencode-zen", fetchImpl });
    expect(seen[0]?.url).toBe("https://opencode.ai/inference/openai/v1/models");
    expect(seen[0]?.headers.get("user-agent")).toBe(OPENCODE_CLI_USER_AGENT);
    expect(models).toEqual([
      {
        id: "big-pickle",
        name: "Big Pickle",
        created: 1_797_772_601_000,
        contextLength: 200_000,
      },
      { id: "subq-savant-1.4-free" },
    ]);
  });

  it("reads Go's catalog and drops non-chat metadata entries", async () => {
    const seen: { url: string; headers: Headers }[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      seen.push({ url: String(input), headers: new Headers(init?.headers) });
      return json({
        data: [
          { id: "deepseek-v4.1-flash", type: "chat", recommended_api: "chat-completions" },
          { id: "minimax-m4", type: "chat", recommended_api: "chat-completions" },
          { id: "gemini-4-argon", type: "chat", recommended_api: "interactions" },
          { id: "claude-haiku-5-5", type: "chat", recommended_api: "messages" },
          { id: "grok-4.7", type: "chat", recommended_api: "responses" },
          { id: "jev-1.16", type: "decision", recommended_api: "systemone" },
          { id: "gpt-6-luna-decision", type: "decision", recommended_api: "systemone" },
          { id: "gemini-decision-2", type: "decision", recommended_api: "systemone" },
          { id: "qwen3-embedding-8b", type: "embedding", recommended_api: "embeddings" },
          { id: "gemini-embedding-2", type: "embedding", recommended_api: "embeddings" },
        ],
      });
    };
    const models = await listModels({ preset: "opencode-go", apiKey: "k", fetchImpl });
    expect(seen[0]?.url).toBe("https://opencode.ai/inference/go/openai/v1/models");
    expect(seen[0]?.headers.get("authorization")).toBe("Bearer k");
    expect(models.map((model) => model.id)).toEqual([
      "deepseek-v4.1-flash",
      "minimax-m4",
      "gemini-4-argon",
      "claude-haiku-5-5",
      "grok-4.7",
    ]);
  });

  it("supports custom local endpoints without a key and rejects unknown presets or bad URLs", async () => {
    const localFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(json({ data: [{ id: "llama3.3", context_window: 131_072 }] }));
    expect(
      await listModels({
        baseUrl: "http://127.0.0.1:11434/v1",
        fetchImpl: localFetch,
      }),
    ).toEqual([{ id: "llama3.3", contextLength: 131_072 }]);
    expect(String(localFetch.mock.calls[0]![0])).toBe("http://127.0.0.1:11434/v1/models");
    expect(new Headers(localFetch.mock.calls[0]![1]?.headers).has("authorization")).toBe(false);

    await expect(listModels({ baseUrl: "ftp://bad.example" })).rejects.toThrow(TypeError);
    await expect(listModels({ preset: "nope" as ProviderPresetId })).rejects.toThrow(
      /Unknown provider preset/,
    );
  });
});
