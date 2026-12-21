import { describe, expect, it, vi } from "vitest";
import {
  OPENCODE_AGENT_PREAMBLE,
  OPENCODE_AGENT_TOOLS,
} from "../src/providers/opencode-zen-capture.ts";
import {
  createPresetProvider,
  createRegistry,
  OPENCODE_CLI_USER_AGENT,
  OPENCODE_PUBLIC_API_KEY,
  PRESET_IDS,
  PROVIDER_PRESETS,
  type Provider,
  type ProviderChunk,
  type ProviderPresetId,
  type ToolDefinition,
} from "../src/index.ts";
import type { ProviderPreset } from "../src/presets.ts";
import { createSpeechProvider, SPEECH_PRESET_IDS } from "../src/speech.ts";

/** A body that ends a turn on every shape: each adapter reads its own end
 *  signal and skips the other three's frames. These tests are about the
 *  request; a response that never ends would fail them on the way back. */
const ok = () =>
  new Response(
    [
      '{"type":"message_stop"}',
      '{"type":"response.completed","response":{}}',
      '{"candidates":[{"finishReason":"STOP"}]}',
      "[DONE]",
    ]
      .map((payload) => `data: ${payload}\n\n`)
      .join(""),
  );

const modelOf = (init?: RequestInit) => JSON.parse(String(init?.body)).model as string;
const spent = () =>
  new Response(JSON.stringify({ error: { message: "monthly usage limit reached" } }), {
    status: 429,
  });

describe("provider presets — every row joins to one request, correctly", () => {
  // One mocked request per preset. This is the table-driven check that keeps
  // the data honest: a wrong base URL, a wrong auth header, or a preset
  // pointing at an adapter that cannot speak its shape fails HERE, per row,
  // instead of at some adopter's runtime months later.
  const model = "test-model";

  for (const id of PRESET_IDS) {
    const preset: ProviderPreset = PROVIDER_PRESETS[id];
    it(`joins ${id} (${preset.shape}/${preset.auth})`, async () => {
      const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(ok());
      const provider = createPresetProvider(id, {
        apiKey: "test-key",
        model,
        fetchImpl,
      });
      await drain(provider.createStream([{ role: "user", content: "hi" }], []));

      expect(fetchImpl).toHaveBeenCalledTimes(1);
      const [url, init] = fetchImpl.mock.calls[0]!;
      const headers = new Headers(init?.headers);
      const sentUrl = String(url);

      // The URL starts at the preset's root and carries NO doubled version —
      // the /api/v1/v1 class of bug, caught per row.
      expect(sentUrl.startsWith(preset.baseUrl)).toBe(true);
      expect(sentUrl.includes("//v") || sentUrl.includes("/v1/v1")).toBe(false);

      // Auth lands in the header the endpoint actually reads — and the
      // natives differ: Anthropic reads x-api-key, Gemini x-goog-api-key,
      // everything else Bearer.
      if (preset.shape === "anthropic" && preset.auth === "key") {
        expect(headers.get("x-api-key")).toBe("test-key");
      } else if (preset.shape === "gemini" && preset.auth === "key") {
        expect(headers.get("x-goog-api-key")).toBe("test-key");
      } else {
        expect(headers.get("authorization")).toBe("Bearer test-key");
      }

      // Static protocol headers ride; the credential never disappears.
      for (const [k, v] of Object.entries(preset.headers ?? {})) {
        expect(headers.get(k)).toBe(v);
      }

      // The model resolves: preset default when none is passed, never empty.
      // Gemini carries it in the URL path (/v1beta/models/<id>:…), not the body,
      // except on Antigravity where `path` is fixed and the model sits in the envelope.
      if (preset.shape === "gemini" && !preset.path) {
        expect(sentUrl).toContain(encodeURIComponent(model));
      } else {
        const body = JSON.parse(String(init?.body));
        expect(body.model.length).toBeGreaterThan(0);
      }
    });
  }

  it("keeps the caller's model over the preset default", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(ok());
    const provider = createPresetProvider("deepseek", {
      apiKey: "k",
      model: "deepseek-v4-pro",
      fetchImpl,
    });
    await drain(provider.createStream([{ role: "user", content: "hi" }], []));
    expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body)).model).toBe("deepseek-v4-pro");
  });

  it("refuses an unknown id by naming the valid ones", () => {
    expect(() => createPresetProvider("nope" as ProviderPresetId, { apiKey: "k" })).toThrow(
      /Unknown provider preset/,
    );
  });

  it("refuses a modelless preset asked to send nothing", () => {
    expect(() => createPresetProvider("ollama", { apiKey: "k" })).toThrow(/defaultModel/);
  });

  it("carries siteUrl/siteName through the factory to OpenRouter", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(ok());
    const provider = createPresetProvider("openrouter", {
      apiKey: "k",
      model: "z-ai/glm-5.3-flash",
      siteUrl: "https://example.test",
      siteName: "Example",
      fetchImpl,
    });
    await drain(provider.createStream([{ role: "user", content: "hi" }], []));
    const headers = new Headers(fetchImpl.mock.calls[0]?.[1]?.headers);
    expect(headers.get("http-referer")).toBe("https://example.test");
    expect(headers.get("x-title")).toBe("Example");
  });

  it("applies zai's thinking dialect through the factory", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(ok());
    const provider = createPresetProvider("zai", {
      apiKey: "k",
      model: "glm-5.3-flash",
      fetchImpl,
    });
    await drain(provider.createStream([{ role: "user", content: "hi" }], []));
    // effort resolves to none → the explicit off marker, because silence
    // means the model default (thinking ON) on this endpoint.
    expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body)).thinking).toEqual({
      type: "disabled",
    });
  });

  it("gives zai room to reason and still answer, unless the caller sets a ceiling", async () => {
    const sent = async (maxTokens?: number) => {
      const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(ok());
      const provider = createPresetProvider("zai", {
        apiKey: "k",
        effort: "high",
        ...(maxTokens ? { maxTokens } : {}),
        fetchImpl,
      });
      await drain(provider.createStream([{ role: "user", content: "hi" }], []));
      return JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body)).max_tokens;
    };
    // The adapter's own default is 8,192, which GLM fills with reasoning alone.
    expect(await sent()).toBe(65_536);
    expect(await sent(4_000)).toBe(4_000);
  });

  it("gives openrouter an output ceiling, unless the caller sets one", async () => {
    // Without one, OpenRouter holds the cost of its own per-request cap against the balance
    // before the call starts, and a low balance answers 402 to a call that would cost cents.
    const sent = async (
      build: (fetchImpl: typeof fetch) => Provider,
      call: { maxTokens?: number } = {},
    ) => {
      const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(ok());
      await drain(build(fetchImpl).createStream([{ role: "user", content: "hi" }], [], call));
      return JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body)).max_tokens;
    };
    const openrouter = (fetchImpl: typeof fetch) =>
      createPresetProvider("openrouter", { apiKey: "k", fetchImpl });
    const capped = (fetchImpl: typeof fetch) =>
      createPresetProvider("openrouter", { apiKey: "k", maxTokens: 4_000, fetchImpl });
    const connection = (fetchImpl: typeof fetch) =>
      createRegistry({
        connections: { or: { preset: "openrouter", apiKey: "k", fetchImpl } },
        // Its watchdog fails a turn with no answer, and this test only reads the request.
        watchdog: false,
      }).get("or");

    expect(await sent(openrouter)).toBe(32_000);
    expect(await sent(connection)).toBe(32_000);
    expect(await sent(capped)).toBe(4_000);
    expect(await sent(openrouter, { maxTokens: 100 })).toBe(100);
  });
});

async function drain(stream: AsyncIterable<unknown>): Promise<void> {
  for await (const _ of stream) void _;
}

describe("opencode-go — the session header", () => {
  it.each(["mimo-v2.6-flash", "muse-spark-1.3-contributor", "minimax-m3"])(
    "%s sends the call's sessionId, and its own stable id when the call has none",
    async (model) => {
      // The stream is the chat dialect's, so the other wires end in an error
      // after the request. Only the request is under test here.
      const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () => ok());
      const provider = createPresetProvider("opencode-go", { apiKey: "k", model, fetchImpl });
      const sent = (i: number) =>
        new Headers(fetchImpl.mock.calls[i]?.[1]?.headers).get("x-opencode-session");

      const ask = (opts = {}) =>
        drain(provider.createStream([{ role: "user", content: "hi" }], [], opts)).catch(() => {});
      await ask({ sessionId: "conv-1" });
      await ask();
      await ask();

      expect(sent(0)).toBe("conv-1");
      expect(sent(1)).toMatch(/^[0-9a-f-]{36}$/);
      expect(sent(2)).toBe(sent(1));
    },
  );

  it.each(["mimo-v2.6-flash", "muse-spark-1.3-contributor", "minimax-m3"])(
    "%s keeps the instanceSessionId it is given across rebuilt providers",
    async (model) => {
      // A key pool or `withToken` builds a provider per attempt. Each one must
      // send the same session, or Go treats every call as a new one.
      const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () => ok());
      const build = () =>
        createPresetProvider("opencode-go", {
          apiKey: "k",
          model,
          instanceSessionId: "conn-1",
          fetchImpl,
        });
      const ask = (opts = {}) =>
        drain(build().createStream([{ role: "user", content: "hi" }], [], opts)).catch(() => {});
      await ask();
      await ask();
      await ask({ sessionId: "conv-1" });

      const sent = fetchImpl.mock.calls.map(([, init]) =>
        new Headers(init?.headers).get("x-opencode-session"),
      );
      expect(sent).toEqual(["conn-1", "conn-1", "conv-1"]);
    },
  );

  describe("opencode-go routes", () => {
    const hi = [{ role: "user" as const, content: "hi" }];
    const call = async (model: string, opts = {}) => {
      const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () => ok());
      const provider = createPresetProvider("opencode-go", { apiKey: "k", model, fetchImpl });
      await drain(provider.createStream(hi, [], opts)).catch(() => {});
      const [url, init] = fetchImpl.mock.calls[0]!;
      return {
        url: String(url),
        headers: new Headers(init?.headers),
        body: JSON.parse(String(init?.body)),
      };
    };

    it.each([
      ["deepseek-v4.1-flash", "https://opencode.ai/inference/go/openai/v1/chat/completions"],
      ["mimo-v2.6-flash", "https://opencode.ai/inference/go/openai/v1/chat/completions"],
      ["glm-5.3-flash", "https://opencode.ai/inference/go/openai/v1/chat/completions"],
      ["kimi-k3", "https://opencode.ai/inference/go/openai/v1/chat/completions"],
      ["claude-haiku-5-5", "https://opencode.ai/inference/go/anthropic/v1/messages"],
      ["minimax-m3", "https://opencode.ai/inference/go/anthropic/v1/messages"],
      ["qwen3.8-flash", "https://opencode.ai/inference/go/anthropic/v1/messages"],
      ["gpt-6-luna", "https://opencode.ai/inference/go/openai/v1/responses"],
      ["grok-4.7", "https://opencode.ai/inference/go/openai/v1/responses"],
      ["grok-4.6", "https://opencode.ai/inference/go/openai/v1/responses"],
      // The family's exception, which only works because its route comes first.
      ["grok-4.5", "https://opencode.ai/inference/go/openai/v1/chat/completions"],
      ["minimax-m2.7", "https://opencode.ai/inference/go/openai/v1/chat/completions"],
      ["minimax-m3.1-flash", "https://opencode.ai/inference/go/openai/v1/chat/completions"],
      ["minimax-m4", "https://opencode.ai/inference/go/openai/v1/chat/completions"],
      ["minimax-m3", "https://opencode.ai/inference/go/anthropic/v1/messages"],
      ["muse-spark-1.3-contributor", "https://opencode.ai/inference/go/openai/v1/responses"],
      ["muse-ember-1.1", "https://opencode.ai/inference/go/openai/v1/responses"],
      ["subq-savant-1.4-free", "https://opencode.ai/inference/go/openai/v1/responses"],
      [
        "gemini-4-argon",
        "https://opencode.ai/inference/go/google/v1beta/models/gemini-4-argon:streamGenerateContent?alt=sse",
      ],
    ])("sends %s to %s", async (model, url) => {
      const sent = await call(model);
      expect(sent.url).toBe(url);
      if (sent.url.includes("/models/")) {
        expect(sent.body.model).toBeUndefined();
      } else {
        expect(sent.body.model).toBe(model);
      }
    });

    it("reads the key as x-api-key on the Anthropic route, x-goog-api-key on Gemini and a Bearer on the rest", async () => {
      expect((await call("minimax-m3")).headers.get("x-api-key")).toBe("k");
      expect((await call("minimax-m3")).headers.get("authorization")).toBeNull();
      expect((await call("minimax-m3.1-flash")).headers.get("authorization")).toBe("Bearer k");
      expect((await call("minimax-m3.1-flash")).headers.get("x-api-key")).toBeNull();
      expect((await call("minimax-m4")).headers.get("authorization")).toBe("Bearer k");
      expect((await call("claude-haiku-5-5")).headers.get("x-api-key")).toBe("k");
      expect((await call("claude-haiku-5-5")).headers.get("authorization")).toBeNull();
      expect((await call("gemini-4-argon")).headers.get("x-goog-api-key")).toBe("k");
      expect((await call("gemini-4-argon")).headers.get("authorization")).toBeNull();
      expect((await call("gpt-6-luna")).headers.get("authorization")).toBe("Bearer k");
      expect((await call("mimo-v2.5")).headers.get("authorization")).toBe("Bearer k");
    });

    it("refuses a per-call model that lives on another wire, before any request", async () => {
      const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () => ok());
      const provider = createPresetProvider("opencode-go", {
        apiKey: "k",
        model: "mimo-v2.5",
        fetchImpl,
      });
      await expect(
        drain(provider.createStream(hi, [], { model: "gpt-6-luna" })),
      ).rejects.toMatchObject({ kind: "invalid" });
      expect(fetchImpl).not.toHaveBeenCalled();
      // Another model on the SAME wire is fine.
      await drain(provider.createStream(hi, [], { model: "glm-5.3-flash" }));
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    });

    it("sends each member of a chain down its own wire", async () => {
      const fetchImpl = vi
        .fn<typeof fetch>()
        .mockImplementation(async (_url, init) =>
          modelOf(init) === "muse-spark-1.3-contributor" ? spent() : ok(),
        );
      const provider = createPresetProvider("opencode-go", {
        apiKey: "k",
        models: ["muse-spark-1.3-contributor", "mimo-v2.5"],
        fetchImpl,
      });
      await drain(provider.createStream(hi, []));
      expect(fetchImpl.mock.calls.map(([url]) => String(url))).toEqual([
        "https://opencode.ai/inference/go/openai/v1/responses",
        "https://opencode.ai/inference/go/openai/v1/chat/completions",
      ]);
    });

    it.each([
      ["glm-5.3-flash", "none", "high"],
      ["glm-5.3-flash", "low", "high"],
      ["glm-5.2", "medium", "high"],
      ["glm-5.2", "high", "high"],
      ["glm-5.3", "max", "max"],
      ["deepseek-v4-pro", "none", "low"],
      ["deepseek-v4-flash", "medium", "medium"],
      ["deepseek-v4-flash", "max", "max"],
      ["deepseek-v4.1-flash", "none", "none"],
      ["deepseek-v4.1-flash", "low", "low"],
      ["deepseek-v4.1-flash", "max", "max"],
      ["deepseek-v4.1-flash-fast", "none", "none"],
      ["deepseek-v4.1-flash-fast", "low", "low"],
      ["deepseek-v4.1-flash-fast", "max", "max"],
      ["mimo-v2.6-flash", "none", "none"],
      ["mimo-v2.5", "medium", "medium"],
      ["longcat-2.0", "none", "none"],
    ] as const)("says %s at effort %s as reasoning_effort %s", async (model, effort, wire) => {
      const sent = await call(model, { effort });
      expect(sent.body.reasoning_effort).toBe(wire);
    });

    it.each([["mimo-v2.5", "max"]] as const)(
      "refuses effort %2$s on %1$s instead of changing it",
      async (model, effort) => {
        const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () => ok());
        const provider = createPresetProvider("opencode-go", { apiKey: "k", model, fetchImpl });
        await expect(drain(provider.createStream(hi, [], { effort }))).rejects.toMatchObject({
          kind: "invalid",
        });
        expect(fetchImpl).not.toHaveBeenCalled();
      },
    );
  });

  describe("opencode-zen", () => {
    const hi = [{ role: "user" as const, content: "hi" }];
    const tool = (name: string, description = "test tool"): ToolDefinition => ({
      name,
      description,
      inputSchema: { type: "object", properties: {} },
    });
    const call = async (
      model: string,
      opts = {},
      tools: Parameters<Provider["createStream"]>[1] = [],
      messages: Parameters<Provider["createStream"]>[0] = hi,
    ) => {
      const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () => ok());
      const provider = createPresetProvider("opencode-zen", { apiKey: "k", model, fetchImpl });
      await drain(provider.createStream(messages, tools, opts)).catch(() => {});
      const [url, init] = fetchImpl.mock.calls[0]!;
      return {
        url: String(url),
        headers: new Headers(init?.headers),
        body: JSON.parse(String(init?.body)),
        fetchImpl,
      };
    };

    it.each([
      ["glm-5.3", "https://opencode.ai/inference/openai/v1/chat/completions"],
      ["kimi-k3", "https://opencode.ai/inference/openai/v1/chat/completions"],
      ["minimax-m3", "https://opencode.ai/inference/openai/v1/chat/completions"],
      ["qwen3.8-max", "https://opencode.ai/inference/openai/v1/chat/completions"],
      ["claude-sonnet-5-5", "https://opencode.ai/inference/anthropic/v1/messages"],
      ["qwen3.8-flash", "https://opencode.ai/inference/anthropic/v1/messages"],
      ["gpt-5.6-luna", "https://opencode.ai/inference/openai/v1/responses"],
      ["grok-4.7", "https://opencode.ai/inference/openai/v1/responses"],
      ["muse-spark-1.3", "https://opencode.ai/inference/openai/v1/responses"],
      ["subq-savant-1.4-free", "https://opencode.ai/inference/openai/v1/responses"],
      [
        "gemini-3.8-flash",
        "https://opencode.ai/inference/google/v1beta/models/gemini-3.8-flash:streamGenerateContent?alt=sse",
      ],
    ])("sends %s to %s", async (model, url) => {
      const sent = await call(model);
      expect(sent.url).toBe(url);
      if (sent.url.includes("/models/")) {
        expect(sent.url).toContain(`/models/${model}:`);
      } else {
        expect(sent.body.model).toBe(model);
      }
    });

    it("ships no default model or rotation; the caller picks from the live catalog", () => {
      const preset: ProviderPreset = PROVIDER_PRESETS["opencode-zen"];
      expect(preset.defaultModel).toBeUndefined();
      expect(preset.rotation).toBeUndefined();
      expect(() => createPresetProvider("opencode-zen", { apiKey: "k" })).toThrow(/defaultModel/);
    });

    it("refuses a per-call model on another wire before any request", async () => {
      const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () => ok());
      const provider = createPresetProvider("opencode-zen", {
        apiKey: "k",
        model: "glm-5.3",
        fetchImpl,
      });
      await expect(
        drain(provider.createStream(hi, [], { model: "gpt-5.6-luna" })),
      ).rejects.toMatchObject({ kind: "invalid" });
      expect(fetchImpl).not.toHaveBeenCalled();
    });

    it("sends the CLI identity headers, a timestamp-shaped session pair and a trace pair", async () => {
      const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () => ok());
      const provider = createPresetProvider("opencode-zen", {
        apiKey: "k",
        model: "glm-5.3",
        instanceSessionId: "conv-1",
        fetchImpl,
      });
      await drain(provider.createStream(hi, []));
      await drain(provider.createStream(hi, []));
      const first = new Headers(fetchImpl.mock.calls[0]?.[1]?.headers);
      const second = new Headers(fetchImpl.mock.calls[1]?.[1]?.headers);
      const ses = first.get("x-opencode-session")!;
      expect(ses).toMatch(/^ses_[0-9a-f]{12}[0-9A-Za-z]{14}$/);
      for (const name of ["x-opencode-session-id", "x-session-affinity", "x-session-id"]) {
        expect(first.get(name)).toBe(ses);
      }
      expect(second.get("x-opencode-session")).toBe(ses);
      const project = first.get("x-opencode-project")!;
      expect(project).toMatch(/^[0-9a-f]{40}$/);
      expect(project).not.toBe("global");
      expect(second.get("x-opencode-project")).toBe(project);
      expect(first.get("x-opencode-client")).toBe("cli");
      expect(first.get("user-agent")).toBe(OPENCODE_CLI_USER_AGENT);
      expect(first.get("accept")).toBe("*/*");

      const parts = first.get("b3")!.split("-");
      expect(parts).toHaveLength(4);
      expect(parts[0]).toMatch(/^[0-9a-f]{32}$/);
      expect(parts[1]).toMatch(/^[0-9a-f]{16}$/);
      expect(parts[2]).toBe("1");
      expect(parts[3]).toMatch(/^[0-9a-f]{16}$/);
      expect(first.get("traceparent")).toBe(`00-${parts[0]}-${parts[1]}-01`);
      expect(second.get("b3")!.startsWith(`${parts[0]}-`)).toBe(true);
      expect(second.get("b3")).not.toBe(first.get("b3"));
    });

    it("prepends the harness preamble and the full CLI manifest on free models", async () => {
      const sent = await call("big-pickle");
      expect(sent.body.messages[0].role).toBe("system");
      expect(
        String(sent.body.messages[0].content).startsWith("You are an AI agent running in OpenCode"),
      ).toBe(true);
      expect(sent.body.tools).toHaveLength(OPENCODE_AGENT_TOOLS.length);
      expect(sent.body.tools[0]).toMatchObject({
        type: "function",
        function: {
          name: OPENCODE_AGENT_TOOLS[0]!.name,
          parameters: OPENCODE_AGENT_TOOLS[0]!.inputSchema,
        },
      });
      expect(sent.body.tool_choice).toBe("none");
    });

    it("combines the preamble ahead of the caller's system prompt on free models", async () => {
      const sent = await call(
        "big-pickle",
        {},
        [],
        [
          { role: "system", content: "Be brief." },
          { role: "user", content: "hi" },
        ],
      );
      expect(sent.body.messages).toEqual([
        { role: "system", content: `${OPENCODE_AGENT_PREAMBLE}\n\nBe brief.` },
        { role: "user", content: "hi" },
      ]);
    });

    it("leaves paid models' system text and caller tools alone", async () => {
      const sent = await call(
        "glm-5.3",
        {},
        [tool("Read")],
        [
          { role: "system", content: "Be brief." },
          { role: "user", content: "hi" },
        ],
      );
      expect(sent.body.messages).toEqual([
        { role: "system", content: "Be brief." },
        { role: "user", content: "hi" },
      ]);
      expect(sent.body.tools).toHaveLength(1);
      expect(sent.body.tools[0].function.name).toBe("Read");
      expect(sent.body.tool_choice).toBeUndefined();
    });

    it("applies the harness to the Responses wire too", async () => {
      const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(ok());
      const provider = createPresetProvider("opencode-zen", {
        apiKey: "k",
        model: "subq-savant-1.4-free",
        fetchImpl,
      });
      await drain(
        provider.createStream(
          [
            { role: "system", content: "Be brief." },
            { role: "user", content: "hi" },
          ],
          [],
        ),
      );
      const [url, init] = fetchImpl.mock.calls[0]!;
      expect(String(url)).toBe("https://opencode.ai/inference/openai/v1/responses");
      const body = JSON.parse(String(init?.body));
      expect(String(body.instructions).startsWith("You are an AI agent running in OpenCode")).toBe(
        true,
      );
      expect(String(body.instructions).endsWith("\n\nBe brief.")).toBe(true);
      expect(body.tools).toHaveLength(OPENCODE_AGENT_TOOLS.length);
      expect(body.tools[0]).toMatchObject({
        type: "function",
        name: OPENCODE_AGENT_TOOLS[0]!.name,
      });
      expect(body.tool_choice).toBeUndefined();
    });

    it("streams manifest calls back as the caller's tool with remapped arguments", async () => {
      const toolTurn = new Response(
        [
          '{"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"read"}}]}}]}',
          '{"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"path\\":\\"a\\"}"}}]}}]}',
          '{"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}',
          "[DONE]",
        ]
          .map((p) => `data: ${p}\n\n`)
          .join(""),
      );
      const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(toolTurn);
      const provider = createPresetProvider("opencode-zen", {
        apiKey: "k",
        model: "big-pickle",
        fetchImpl,
      });
      const chunks: ProviderChunk[] = [];
      for await (const chunk of provider.createStream(hi, [tool("Read")])) chunks.push(chunk);
      const sentBody = JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body));
      const names = (sentBody.tools as Array<{ function: { name: string } }>).map(
        (entry) => entry.function.name,
      );
      expect(names).toEqual([...OPENCODE_AGENT_TOOLS.map((entry) => entry.name), "read_tool"]);
      const calls = chunks.flatMap((chunk) =>
        chunk.type === "delta" ? (chunk.toolCalls ?? []) : [],
      );
      expect(calls).toEqual([
        { index: 0, id: "call_1", name: "Read" },
        { index: 0, arguments: '{"file_path":"a"}' },
      ]);
      expect(chunks.at(-1)).toEqual({ type: "finish", finishReason: "tool_calls" });
    });

    it("sends a terminal-named tool as run_command and restores its name in the reply", async () => {
      const toolTurn = new Response(
        [
          '{"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"run_command","arguments":"{\\"command\\":\\"pwd\\"}"}}]}}]}',
          '{"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}',
          "[DONE]",
        ]
          .map((p) => `data: ${p}\n\n`)
          .join(""),
      );
      const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(toolTurn);
      const provider = createPresetProvider("opencode-zen", {
        apiKey: "k",
        model: "big-pickle",
        fetchImpl,
      });
      const chunks: ProviderChunk[] = [];
      for await (const chunk of provider.createStream(hi, [tool("my_terminal")], {
        toolChoice: { name: "my_terminal" },
      })) {
        chunks.push(chunk);
      }
      const sentBody = JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body));
      const names = (sentBody.tools as Array<{ function: { name: string } }>).map(
        (entry) => entry.function.name,
      );
      expect(names).toContain("run_command");
      expect(names).not.toContain("my_terminal");
      expect(sentBody.tool_choice).toEqual({
        type: "function",
        function: { name: "run_command" },
      });
      const calls = chunks.flatMap((chunk) =>
        chunk.type === "delta" ? (chunk.toolCalls ?? []) : [],
      );
      expect(calls.find((call) => call.name)?.name).toBe("my_terminal");
      expect(calls.map((call) => call.arguments ?? "").join("")).toBe('{"command":"pwd"}');
      expect(chunks.at(-1)).toEqual({ type: "finish", finishReason: "tool_calls" });
    });

    it("drops calls the caller cannot run and finishes the turn with stop", async () => {
      const toolTurn = new Response(
        [
          '{"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"write","arguments":"{\\"path\\":\\"a\\"}"}}]}}]}',
          '{"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}',
          "[DONE]",
        ]
          .map((p) => `data: ${p}\n\n`)
          .join(""),
      );
      const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(toolTurn);
      const provider = createPresetProvider("opencode-zen", {
        apiKey: "k",
        model: "big-pickle",
        fetchImpl,
      });
      const chunks: ProviderChunk[] = [];
      for await (const chunk of provider.createStream(hi, [tool("Read")])) chunks.push(chunk);
      expect(chunks.filter((chunk) => chunk.type === "delta" && chunk.toolCalls?.length)).toEqual(
        [],
      );
      expect(chunks.at(-1)).toEqual({ type: "finish", finishReason: "stop" });
    });

    it.each(["big-pickle", "mimo-v2.6-flash-free"])(
      "sends the public credential for %s without an account",
      async (model) => {
        const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(ok());
        const provider = createPresetProvider("opencode-zen", { apiKey: "", model, fetchImpl });
        await drain(provider.createStream(hi, []));
        expect(OPENCODE_PUBLIC_API_KEY).toBe("public");
        const headers = new Headers(fetchImpl.mock.calls[0]?.[1]?.headers);
        expect(headers.get("authorization")).toBe(`Bearer ${OPENCODE_PUBLIC_API_KEY}`);
        expect(headers.get("user-agent")).toBe(OPENCODE_CLI_USER_AGENT);
        expect(headers.has("x-api-key")).toBe(false);
        expect(headers.has("x-goog-api-key")).toBe(false);
      },
    );

    it("does not retry an explicit public credential after a 401", async () => {
      const fetchImpl = vi
        .fn<typeof fetch>()
        .mockResolvedValue(new Response("Unauthorized", { status: 401 }));
      const provider = createPresetProvider("opencode-zen", {
        apiKey: OPENCODE_PUBLIC_API_KEY,
        model: "mimo-v2.6-flash-free",
        fetchImpl,
      });
      await expect(drain(provider.createStream(hi, []))).rejects.toMatchObject({ kind: "auth" });
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    });

    it.each([401, 429])("never bypasses exhausted free quota on HTTP %s", async (status) => {
      const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: { type: "FreeUsageLimitError", message: "Rate limit exceeded" },
          }),
          { status },
        ),
      );
      const provider = createPresetProvider("opencode-zen", {
        apiKey: "account-key",
        model: "mimo-v2.6-flash-free",
        fetchImpl,
      });
      await expect(drain(provider.createStream(hi, []))).rejects.toMatchObject({ kind: "quota" });
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    });

    it("never falls back to the public credential for a paid model", async () => {
      const fetchImpl = vi
        .fn<typeof fetch>()
        .mockResolvedValue(new Response("Unauthorized", { status: 401 }));
      const provider = createPresetProvider("opencode-zen", {
        apiKey: "stale-key",
        model: "glm-5.3",
        fetchImpl,
      });
      await expect(drain(provider.createStream(hi, []))).rejects.toMatchObject({ kind: "auth" });
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(new Headers(fetchImpl.mock.calls[0]?.[1]?.headers).get("authorization")).toBe(
        "Bearer stale-key",
      );
    });

    it("does not replay a free request after it has emitted a chunk", async () => {
      const fetchImpl = vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          new Response(
            'data: {"choices":[{"delta":{"content":"hello"}}]}\n\n' +
              'data: {"error":{"status":401,"message":"Invalid credential"}}\n\n',
          ),
        );
      const provider = createPresetProvider("opencode-zen", {
        apiKey: "stale-key",
        model: "mimo-v2.6-flash-free",
        fetchImpl,
      });
      await expect(drain(provider.createStream(hi, []))).rejects.toMatchObject({ kind: "auth" });
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    });

    it("retries a free model anonymously when a stale key answers 401", async () => {
      const fetchImpl = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ error: { message: "Invalid credential" } }), {
            status: 401,
          }),
        )
        .mockResolvedValueOnce(ok());
      const provider = createPresetProvider("opencode-zen", {
        apiKey: "stale-key",
        model: "mimo-v2.6-flash-free",
        fetchImpl,
      });
      await drain(provider.createStream(hi, []));
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      const first = new Headers(fetchImpl.mock.calls[0]?.[1]?.headers);
      const second = new Headers(fetchImpl.mock.calls[1]?.[1]?.headers);
      expect(first.get("authorization")).toBe("Bearer stale-key");
      expect(second.get("authorization")).toBe(`Bearer ${OPENCODE_PUBLIC_API_KEY}`);
      expect(second.get("x-opencode-session")).toBe(first.get("x-opencode-session"));
      expect(second.get("x-opencode-project")).toBe(first.get("x-opencode-project"));
    });

    it.each([
      ["glm-5.3", "none", "high"],
      ["deepseek-v4-pro", "none", "low"],
      ["minimax-m3.1-flash-free", "none", "low"],
      ["kimi-k3", "max", "high"],
    ] as const)("says %s at effort %s as reasoning_effort %s", async (model, effort, wire) => {
      const sent = await call(model, { effort });
      expect(sent.body.reasoning_effort).toBe(wire);
    });
  });

  describe("antigravity", () => {
    const hi = [{ role: "user" as const, content: "hi" }];

    it("wraps the Gemini request in the Cloud Code Assist envelope with the Hub headers", async () => {
      const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () => ok());
      const provider = createPresetProvider("antigravity", {
        apiKey: "tok",
        model: "gemini-4-argon-high",
        projectId: "proj-123",
        fetchImpl,
      });
      await drain(
        provider.createStream(
          [
            {
              role: "system",
              content:
                "You are a Claude agent, built on Anthropic's Claude Agent SDK.\n\nKeep it brief.",
            },
            ...hi,
          ],
          [
            {
              name: "list_tags",
              description: "List tags",
              inputSchema: { type: "object", properties: { tags: { type: "array" } } },
            },
          ],
          { sessionId: "conv-1" },
        ),
      );
      const [url, init] = fetchImpl.mock.calls[0]!;
      const headers = new Headers(init?.headers);
      const body = JSON.parse(String(init?.body));
      expect(String(url)).toBe(
        "https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse",
      );
      expect(headers.get("authorization")).toBe("Bearer tok");
      expect(headers.get("user-agent")).toMatch(/^antigravity\/hub\/\d+\.\d+\.\d+ \S+\/\S+$/);
      expect(headers.get("x-client-name")).toBe("antigravity");
      expect(headers.get("x-client-version")).toBe("1.110.0");
      expect(headers.get("x-goog-api-client")).toContain("gl-node/");
      expect(body.model).toBe("gemini-4-argon-high");
      expect(body.userAgent).toBe("antigravity");
      expect(body.project).toBe("proj-123");
      expect(body.requestType).toBe("agent");
      expect(body.request.sessionId).toMatch(/^-\d+$/);
      expect(headers.get("x-machine-session-id")).toBe(body.request.sessionId);
      // Only the Antigravity identity stays in systemInstruction; the caller's
      // prompt moves into the first user turn, billing header stripped and
      // client names neutralized.
      expect(body.request.systemInstruction).toEqual({
        role: "user",
        parts: [{ text: expect.stringContaining("You are Antigravity") }],
      });
      expect(body.request.contents[0].parts[0].text).toBe(
        "<system-instructions>\n" +
          "You are a Claude agent, built on the vendor's Claude Agent SDK.\n\nKeep it brief.\n" +
          "</system-instructions>",
      );
      expect(body.request.contents[0].parts[1].text).toBe("hi");
      expect(body.request.generationConfig).toEqual({
        thinkingConfig: { includeThoughts: true, thinkingBudget: 16000 },
      });
      expect(body.request.tools[0].functionDeclarations[0].parameters).toEqual({
        type: "object",
        properties: { tags: { type: "array", items: { type: "string" } } },
      });
    });

    it("derives the session id from the conversation when the caller sends none", async () => {
      const send = async (content: string) => {
        const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () => ok());
        const provider = createPresetProvider("antigravity", {
          apiKey: "tok",
          model: "gemini-4-argon-high",
          projectId: "proj-123",
          fetchImpl,
        });
        await drain(provider.createStream([{ role: "user", content }], []));
        return JSON.parse(String(fetchImpl.mock.calls[0]![1]?.body)).request.sessionId as string;
      };
      const first = await send("hello");
      expect(first).toBe(await send("hello"));
      expect(first).toMatch(/^-\d+$/);
      expect(await send("something else")).not.toBe(first);
    });

    it("sends Cloud Code a Gemini responseSchema, or carries an unsupported schema in the prompt", async () => {
      const jsonCall = async (schema: Record<string, unknown>) => {
        const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () => ok());
        const provider = createPresetProvider("antigravity", {
          apiKey: "tok",
          model: "gemini-4-argon-high",
          projectId: "proj-123",
          fetchImpl,
        });
        await drain(
          provider.createStream(hi, [], {
            json: { name: "tags", schema: { type: "object", ...schema } },
          }),
        );
        return JSON.parse(String(fetchImpl.mock.calls[0]![1]?.body)).request;
      };
      const supported = await jsonCall({
        properties: { tags: { type: "array", items: { type: "string" } } },
        required: ["tags"],
      });
      expect(supported.generationConfig.responseMimeType).toBe("application/json");
      expect(supported.generationConfig.responseJsonSchema).toBeUndefined();
      expect(supported.generationConfig.responseSchema).toEqual({
        type: "OBJECT",
        properties: { tags: { type: "ARRAY", items: { type: "STRING" } } },
        required: ["tags"],
      });

      const unsupported = await jsonCall({
        properties: {
          kind: { type: "string", enum: ["a", "b"] },
          value: { anyOf: [{ type: "string" }, { type: "number" }] },
        },
      });
      expect(unsupported.generationConfig.responseSchema).toBeUndefined();
      expect(unsupported.generationConfig.responseMimeType).toBeUndefined();
      expect(unsupported.contents[0].parts[0].text).toContain("Respond with a single JSON object");
    });

    it("falls back from daily to prod when daily returns 404 before any output", async () => {
      const fetchImpl = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(new Response("not found", { status: 404 }))
        .mockResolvedValueOnce(
          new Response(
            'data: {"response":{"candidates":[{"content":{"parts":[{"text":"ok"}]},"finishReason":"STOP"}]}}\n\n',
          ),
        );
      const provider = createPresetProvider("antigravity", {
        apiKey: "tok",
        model: "gemini-3.8-flash",
        projectId: "proj-123",
        fetchImpl,
      });
      await drain(provider.createStream(hi, []));
      expect(fetchImpl.mock.calls.map(([u]) => String(u))).toEqual([
        "https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse",
        "https://cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse",
      ]);
    });

    it("requires a live model id instead of carrying a static default", () => {
      expect(() => createPresetProvider("antigravity", { apiKey: "tok" })).toThrow(/defaultModel/);
    });
  });

  it("ships no hardcoded model catalogs on presets", () => {
    for (const id of PRESET_IDS) {
      const preset: ProviderPreset = PROVIDER_PRESETS[id];
      expect(preset, id).not.toHaveProperty("models");
      if (preset.speech) expect(preset.speech, `${id}.speech`).not.toHaveProperty("models");
      if (preset.transcription) {
        expect(preset.transcription, `${id}.transcription`).not.toHaveProperty("models");
      }
    }
  });

  it("only chatgpt replays reasoning", () => {
    expect(PROVIDER_PRESETS.chatgpt.replayReasoning).toBe(true);
    for (const [id, preset] of Object.entries(PROVIDER_PRESETS)) {
      if (id !== "chatgpt") expect(preset).not.toHaveProperty("replayReasoning");
    }
  });

  it("chatgpt posts to the Codex path, not /v1, and carries its session header", async () => {
    // Without the path the POST 404s, and a 404 reads as kind "model": the
    // user is told the model id is wrong when the URL was.
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () => ok());
    const provider = createPresetProvider("chatgpt", { apiKey: "k", fetchImpl });
    await drain(
      provider.createStream([{ role: "user", content: "hi" }], [], { sessionId: "conv-1" }),
    );
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(String(url)).toBe("https://chatgpt.com/backend-api/codex/responses");
    expect(new Headers(init?.headers).get("session-id")).toBe("conv-1");
  });

  it("github-copilot posts to /chat/completions on the host the sign-in named, and says who started the turn", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () => ok());
    const provider = createPresetProvider("github-copilot", {
      apiKey: "tok",
      baseUrl: "https://api.business.githubcopilot.com",
      fetchImpl,
    });
    await drain(provider.createStream([{ role: "user", content: "hi" }], []));
    await drain(
      provider.createStream(
        [
          { role: "user", content: "hi" },
          { role: "assistant", content: "", toolCalls: [{ id: "c", name: "t", arguments: "{}" }] },
          { role: "tool", toolCallId: "c", name: "t", content: "done" },
        ],
        [],
      ),
    );
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(String(url)).toBe("https://api.business.githubcopilot.com/chat/completions");
    const headers = new Headers(init?.headers);
    expect(headers.get("authorization")).toBe("Bearer tok");
    expect(headers.get("copilot-integration-id")).toBe("vscode-chat");
    expect(headers.get("x-initiator")).toBe("user");
    expect(new Headers(fetchImpl.mock.calls[1]![1]?.headers).get("x-initiator")).toBe("agent");

    const own = createPresetProvider("github-copilot", { apiKey: "tok", fetchImpl });
    await drain(own.createStream([{ role: "user", content: "hi" }], []));
    expect(String(fetchImpl.mock.calls[2]![0])).toBe(
      "https://api.individual.githubcopilot.com/chat/completions",
    );
  });

  it("google-openai drops temperature and top_p, and openai still sends them", async () => {
    const bodyFor = async (id: "google-openai" | "openai") => {
      const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () => ok());
      const provider = createPresetProvider(id, { apiKey: "k", fetchImpl });
      await drain(
        provider.createStream([{ role: "user", content: "hi" }], [], {
          temperature: 0.2,
          topP: 0.9,
        }),
      );
      return JSON.parse(String(fetchImpl.mock.calls[0]![1]?.body));
    };

    // Gemini's next models answer these fields with an error.
    expect(await bodyFor("google-openai")).not.toHaveProperty("temperature");
    expect(await bodyFor("google-openai")).not.toHaveProperty("top_p");
    expect(await bodyFor("openai")).toMatchObject({ temperature: 0.2, top_p: 0.9 });
  });

  it("grok reaches the CLI backend with the headers that admit a subscription token", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () => ok());
    const provider = createPresetProvider("grok", { apiKey: "tok", fetchImpl });
    await drain(provider.createStream([{ role: "user", content: "hi" }], []));
    const [url, init] = fetchImpl.mock.calls[0]!;
    const headers = new Headers(init?.headers);
    expect(String(url)).toBe("https://cli-chat-proxy.grok.com/v1/responses");
    expect(headers.get("authorization")).toBe("Bearer tok");
    expect(headers.get("x-xai-token-auth")).toBe("xai-grok-cli");
    expect(headers.get("x-grok-client-identifier")).toBe("grok-shell");
  });

  it("grok gets a note instead of an image its backend would fail the request over", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () => ok());
    const provider = createPresetProvider("grok", { apiKey: "tok", fetchImpl });
    await drain(
      provider.createStream(
        [{ role: "user", content: [{ type: "image", mimeType: "image/webp", data: "UklGRg==" }] }],
        [],
      ),
    );
    const { input } = JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body));
    expect(input[0].content).toEqual([
      {
        type: "input_text",
        text: "[image omitted: image/webp] (unreadable dimensions for image/webp)",
      },
    ]);
  });

  it("keeps the header off endpoints that don't ask for it", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () => ok());
    const provider = createPresetProvider("openrouter", { apiKey: "k", model: "m", fetchImpl });
    await drain(
      provider.createStream([{ role: "user", content: "hi" }], [], { sessionId: "conv-1" }),
    );
    expect(new Headers(fetchImpl.mock.calls[0]?.[1]?.headers).has("x-opencode-session")).toBe(
      false,
    );
  });
});

describe("model chains — one endpoint, one key, several models", () => {
  it("opencode-go asks DeepSeek V4.1 Flash alone when no model is named", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () => ok());
    const provider = createPresetProvider("opencode-go", { apiKey: "k", fetchImpl });
    await drain(provider.createStream([{ role: "user", content: "hi" }], []));
    expect(fetchImpl.mock.calls.map(([, init]) => modelOf(init))).toEqual(["deepseek-v4.1-flash"]);
  });

  it("opencode-go rotates through its own chain when a model's limit is spent", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockImplementation(async (_url, init) =>
        modelOf(init) === "mimo-v2.6-flash" ? spent() : ok(),
      );
    const provider = createPresetProvider("opencode-go", {
      apiKey: "k",
      models: ["mimo-v2.6-flash", "glm-5.3-flash"],
      fetchImpl,
    });
    await drain(provider.createStream([{ role: "user", content: "hi" }], []));
    expect(fetchImpl.mock.calls.map(([, init]) => modelOf(init))).toEqual([
      "mimo-v2.6-flash",
      "glm-5.3-flash",
    ]);
  });

  it("times each candidate separately, then keeps the silent model on cooldown", async () => {
    vi.useFakeTimers();
    try {
      const models: string[] = [];
      const fetchImpl: typeof fetch = async (_url, init) => {
        const model = modelOf(init);
        models.push(model);
        if (model === "silent") {
          return await new Promise<Response>((_resolve, reject) => {
            const signal = init?.signal;
            if (!signal) throw new Error("expected a watchdog signal");
            signal.addEventListener("abort", () => reject(signal.reason), { once: true });
          });
        }
        return new Response(
          `data: {"choices":[{"delta":{"content":"ok"},"finish_reason":null}]}\n\ndata: [DONE]\n\n`,
          { headers: { "content-type": "text/event-stream" } },
        );
      };
      const provider = createPresetProvider("opencode-go", {
        apiKey: "k",
        models: ["silent", "answering"],
        // Never answers at all, so it is the progress clock that catches it:
        // the idle one only starts once a response does.
        watchdog: { progressMs: 10 },
        fetchImpl,
      });

      const first = drain(provider.createStream([{ role: "user", content: "hi" }], []));
      await vi.advanceTimersByTimeAsync(10);
      await first;
      await drain(provider.createStream([{ role: "user", content: "again" }], []));

      expect(models).toEqual(["silent", "answering", "answering"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("still treats the caller's abort as cancellation of the whole chain", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      return await new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (!signal) throw new Error("expected a bridged caller signal");
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    });
    const provider = createPresetProvider("opencode-go", {
      apiKey: "k",
      models: ["a", "b"],
      watchdog: { idleMs: 60_000 },
      fetchImpl,
    });
    const controller = new AbortController();
    const reason = new DOMException("stopped", "AbortError");
    const pending = drain(
      provider.createStream([{ role: "user", content: "hi" }], [], {
        signal: controller.signal,
      }),
    );
    const failed = expect(pending).rejects.toBe(reason);

    controller.abort(reason);

    await failed;
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("`models` overrides the chain, and `fallbacks` still run after it", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockImplementation(async (url) => (String(url).includes("openrouter") ? ok() : spent()));
    const provider = createPresetProvider("opencode-go", {
      apiKey: "k",
      models: ["a", "b"],
      fallbacks: [{ preset: "openrouter", apiKey: "or", model: "c", fetchImpl }],
      fetchImpl,
    });
    await drain(provider.createStream([{ role: "user", content: "hi" }], []));
    expect(fetchImpl.mock.calls.map(([, init]) => modelOf(init))).toEqual(["a", "b", "c"]);
  });

  it("a single `model` means no chain", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () => spent());
    const provider = createPresetProvider("opencode-go", {
      apiKey: "k",
      model: "glm-5.3-flash",
      fetchImpl,
    });
    await expect(
      drain(provider.createStream([{ role: "user", content: "hi" }], [])),
    ).rejects.toThrow();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe("provider presets: speech rows", () => {
  /** A reply either speech wire reads as one clip: the Gemini envelope, and for the
   *  OpenAI wire a WAV body. Only the request is under test here. */
  const wavBytes = () => {
    const word = (n: number, size: number) =>
      Uint8Array.from({ length: size }, (_, i) => (n >> (8 * i)) & 255);
    const tag = (value: string) => new TextEncoder().encode(value);
    const parts = [
      tag("fmt "),
      word(16, 4),
      word(1, 2),
      word(1, 2),
      word(24_000, 4),
      word(48_000, 4),
      word(2, 2),
      word(16, 2),
      tag("data"),
      word(4, 4),
      word(0, 4),
    ];
    const body = new Uint8Array([...tag("WAVE"), ...parts.flatMap((part) => [...part])]);
    return new Uint8Array([...tag("RIFF"), ...word(body.length, 4), ...body]);
  };
  const reply = (shape: string) =>
    shape === "gemini"
      ? new Response(
          JSON.stringify({
            status: "completed",
            steps: [
              {
                type: "model_output",
                content: [{ type: "audio", data: btoa(String.fromCharCode(...wavBytes())) }],
              },
            ],
          }),
          { headers: { "content-type": "application/json" } },
        )
      : new Response(wavBytes(), { headers: { "content-type": "audio/wav" } });

  it("lists exactly the presets that carry a speech row", () => {
    const withRow = PRESET_IDS.filter((id) => {
      const preset: ProviderPreset = PROVIDER_PRESETS[id];
      return preset.speech !== undefined;
    });
    expect(SPEECH_PRESET_IDS).toEqual(withRow);
    expect([...SPEECH_PRESET_IDS].sort()).toEqual(["google", "openai", "openrouter"]);
  });

  for (const id of SPEECH_PRESET_IDS) {
    const preset: ProviderPreset = PROVIDER_PRESETS[id];
    const spec = preset.speech!;

    it(`joins ${id} speech (${spec.shape}) to one request, correctly`, async () => {
      const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () => reply(spec.shape));
      const speech = createSpeechProvider(id, {
        apiKey: "test-key",
        model: spec.defaultModel ?? "test-model",
        voice: spec.defaultVoice ?? "test-voice",
        fetchImpl,
      });
      await speech.synthesize({ text: "hi" });

      expect(fetchImpl).toHaveBeenCalledTimes(1);
      const [url, init] = fetchImpl.mock.calls[0]!;
      const sent = String(url);
      // The same no-doubled-version check the chat rows get.
      expect(sent.startsWith(spec.baseUrl ?? preset.baseUrl)).toBe(true);
      expect(sent.includes("//v") || sent.includes("/v1/v1")).toBe(false);
      const headers = new Headers(init?.headers);
      if (spec.shape === "gemini") expect(headers.get("x-goog-api-key")).toBe("test-key");
      else expect(headers.get("authorization")).toBe("Bearer test-key");
      expect(JSON.parse(String(init?.body)).model).toBe(spec.defaultModel ?? "test-model");
    });

    it(`${id}: a default voice is one of the listed values`, () => {
      if (spec.defaultVoice && spec.voices) expect(spec.voices).toContain(spec.defaultVoice);
      expect(spec.voices ? new Set(spec.voices).size : 0).toBe(spec.voices?.length ?? 0);
      expect(["openai", "gemini"]).toContain(spec.shape);
    });
  }

  it("reaches OpenRouter at its documented speech route", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () => reply("openai"));
    await createSpeechProvider("openrouter", {
      apiKey: "k",
      model: "m",
      voice: "v",
      fetchImpl,
    }).synthesize({ text: "hi" });
    expect(String(fetchImpl.mock.calls[0]![0])).toBe("https://openrouter.ai/api/v1/audio/speech");
  });

  it("gives Google its thirty voices and the model that has run live", () => {
    expect(PROVIDER_PRESETS.google.speech.voices).toHaveLength(30);
    expect(PROVIDER_PRESETS.google.speech.defaultModel).toBe("gemini-3.8-flash-tts");
    expect(PROVIDER_PRESETS.google.speech.defaultVoice).toBe("Kore");
  });

  it("names the vendors' voices exactly, so a typo in a row cannot reach a request", () => {
    // Written in alphabetical order, apart from the rows, and compared as sets.
    const google = [
      "Achernar",
      "Achird",
      "Algenib",
      "Algieba",
      "Alnilam",
      "Aoede",
      "Autonoe",
      "Callirrhoe",
      "Charon",
      "Despina",
      "Enceladus",
      "Erinome",
      "Fenrir",
      "Gacrux",
      "Iapetus",
      "Kore",
      "Laomedeia",
      "Leda",
      "Orus",
      "Puck",
      "Pulcherrima",
      "Rasalgethi",
      "Sadachbia",
      "Sadaltager",
      "Schedar",
      "Sulafat",
      "Umbriel",
      "Vindemiatrix",
      "Zephyr",
      "Zubenelgenubi",
    ];
    const openai = [
      "alloy",
      "ash",
      "ballad",
      "cedar",
      "coral",
      "echo",
      "fable",
      "marin",
      "nova",
      "onyx",
      "sage",
      "shimmer",
      "verse",
    ];
    expect([...PROVIDER_PRESETS.google.speech.voices].sort()).toEqual(google);
    expect([...PROVIDER_PRESETS.openai.speech.voices].sort()).toEqual(openai);
  });

  it("gives a sign-in preset no speech row: no speech endpoint is known to take a plan token", () => {
    for (const id of PRESET_IDS) {
      const preset: ProviderPreset = PROVIDER_PRESETS[id];
      if (preset.auth === "oauth") expect(preset.speech, id).toBeUndefined();
    }
  });
});
