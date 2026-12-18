import * as hosted from "../src/hosted.ts";
// Golden transcripts: real SSE frame sequences replayed through each adapter,
// asserting the normalized chunks they must produce.
import { describe, expect, it } from "vitest";
import { createAnthropicProvider, toAnthropicMessages } from "../src/providers/anthropic.ts";
import { createOpenAIProvider, effortParams, toOpenAIMessages } from "../src/providers/openai.ts";
import { createPresetProvider } from "../src/providers/factory.ts";
import { ProviderError } from "../src/errors.ts";
import type { HostedTool } from "../src/hosted.ts";
import { collectTurn } from "../src/turn.ts";
import {
  EFFORTS,
  stripReasoning,
  type ChatMessage,
  type Effort,
  type ImagePart,
  type Provider,
  type ProviderChunk,
  type StreamOptions,
  type ToolChoice,
  type ToolDefinition,
} from "../src/types.ts";

/** Records the request and replays a canned SSE transcript. */
function recorder(frames: string[], status = 200) {
  const seen: { url: string; body: Record<string, unknown>; headers: Headers }[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    seen.push({
      url,
      body: JSON.parse(init.body as string),
      headers: new Headers(init.headers),
    });
    if (status !== 200) return new Response("upstream said no", { status });
    const encoder = new TextEncoder();
    return new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          for (const frame of frames) controller.enqueue(encoder.encode(`data: ${frame}\n\n`));
          // How every OpenAI-shape stream ends. The Anthropic shape ignores it.
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
          controller.close();
        },
      }),
      { status: 200 },
    );
  }) as unknown as typeof fetch;
  return { seen, fetchImpl };
}

async function collect(stream: AsyncIterable<ProviderChunk>): Promise<ProviderChunk[]> {
  const out: ProviderChunk[] = [];
  for await (const chunk of stream) out.push(chunk);
  return out;
}

const j = (o: unknown) => JSON.stringify(o);

// ── Anthropic ─────────────────────────────────────────────────────────────

const ANTHROPIC_TEXT_TURN = [
  j({
    type: "message_start",
    message: {
      usage: {
        input_tokens: 100,
        cache_read_input_tokens: 900,
        cache_creation_input_tokens: 50,
      },
    },
  }),
  j({ type: "content_block_start", index: 0, content_block: { type: "text" } }),
  j({ type: "content_block_delta", delta: { type: "text_delta", text: "Hello" } }),
  j({ type: "content_block_delta", delta: { type: "text_delta", text: " there" } }),
  j({ type: "content_block_stop", index: 0 }),
  j({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 12 } }),
  j({ type: "message_stop" }),
];

describe("anthropic adapter", () => {
  it("streams text deltas and a finish reason", async () => {
    const { fetchImpl } = recorder(ANTHROPIC_TEXT_TURN);
    const provider = createAnthropicProvider({ apiKey: "k", model: "claude-sonnet-5", fetchImpl });
    const chunks = await collect(provider.createStream([{ role: "user", content: "hi" }], []));

    expect(chunks.filter((c) => c.content).map((c) => c.content)).toEqual(["Hello", " there"]);
    expect(chunks.find((c) => c.type === "finish")?.finishReason).toBe("stop");
  });

  it("reconciles usage — input_tokens EXCLUDES cache on this shape", async () => {
    // 100 fresh + 900 read + 50 written = 1050 tokens the turn actually billed.
    // Reporting 100 would understate the prompt tenfold and break compaction.
    const { fetchImpl } = recorder(ANTHROPIC_TEXT_TURN);
    const provider = createAnthropicProvider({ apiKey: "k", model: "claude-sonnet-5", fetchImpl });
    const chunks = await collect(provider.createStream([{ role: "user", content: "hi" }], []));

    expect(chunks.find((c) => c.type === "usage")?.usage).toEqual({
      inputTokens: 1_050,
      cachedInputTokens: 900,
      cacheWriteTokens: 50,
      outputTokens: 12,
    });
  });

  it("maps thinking deltas to reasoning", async () => {
    const { fetchImpl } = recorder([
      j({ type: "content_block_start", index: 0, content_block: { type: "thinking" } }),
      j({ type: "content_block_delta", delta: { type: "thinking_delta", thinking: "hmm" } }),
      j({ type: "message_stop" }),
    ]);
    const provider = createAnthropicProvider({ apiKey: "k", model: "claude-sonnet-5", fetchImpl });
    const chunks = await collect(provider.createStream([{ role: "user", content: "hi" }], []));
    expect(chunks.find((c) => c.reasoning)?.reasoning).toBe("hmm");
  });

  it("assembles a tool call from its block and json fragments", async () => {
    const { fetchImpl } = recorder([
      j({
        type: "content_block_start",
        index: 0,
        content_block: { type: "tool_use", id: "toolu_1", name: "search" },
      }),
      j({
        type: "content_block_delta",
        delta: { type: "input_json_delta", partial_json: '{"q":' },
      }),
      j({
        type: "content_block_delta",
        delta: { type: "input_json_delta", partial_json: '"cats"}' },
      }),
      j({ type: "content_block_stop", index: 0 }),
      j({ type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 5 } }),
      j({ type: "message_stop" }),
    ]);
    const provider = createAnthropicProvider({ apiKey: "k", model: "claude-sonnet-5", fetchImpl });
    const chunks = await collect(provider.createStream([{ role: "user", content: "hi" }], []));

    const calls = chunks.flatMap((c) => c.toolCalls ?? []);
    expect(calls[0]).toMatchObject({ index: 0, id: "toolu_1", name: "search" });
    expect(calls.map((c) => c.arguments ?? "").join("")).toBe('{"q":"cats"}');
    expect(chunks.find((c) => c.type === "finish")?.finishReason).toBe("tool_calls");
  });

  it("turns a mid-stream error event into a ProviderError", async () => {
    const { fetchImpl } = recorder([
      j({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } }),
    ]);
    const provider = createAnthropicProvider({ apiKey: "k", model: "claude-sonnet-5", fetchImpl });
    await expect(
      collect(provider.createStream([{ role: "user", content: "hi" }], [])),
    ).rejects.toBeInstanceOf(ProviderError);
  });

  it("sends x-api-key by default and a Bearer when asked", async () => {
    const key = recorder(ANTHROPIC_TEXT_TURN);
    await collect(
      createAnthropicProvider({
        apiKey: "sk-1",
        model: "m",
        fetchImpl: key.fetchImpl,
      }).createStream([{ role: "user", content: "hi" }], []),
    );
    expect(key.seen[0]!.headers.get("x-api-key")).toBe("sk-1");

    const bearer = recorder(ANTHROPIC_TEXT_TURN);
    await collect(
      createAnthropicProvider({
        apiKey: "tok",
        model: "m",
        bearer: true,
        fetchImpl: bearer.fetchImpl,
      }).createStream([{ role: "user", content: "hi" }], []),
    );
    expect(bearer.seen[0]!.headers.get("authorization")).toBe("Bearer tok");
  });

  it("serves any endpoint speaking the dialect — a base url, a Bearer and gateway headers", async () => {
    // This adapter is not "the Anthropic one". Most 2026 vendors publish an
    // Anthropic-dialect endpoint beside their OpenAI-dialect one, and the
    // dialect is the only thing that decides which adapter to use. What varies
    // between them is exactly three fields, so all three are pinned together:
    // the host, where the credential rides (these gateways read Bearer, not
    // x-api-key), and whatever header the gateway wants for itself.
    const { seen, fetchImpl } = recorder(ANTHROPIC_TEXT_TURN);
    await collect(
      createAnthropicProvider({
        apiKey: "sk-or-1",
        model: "glm-5",
        baseUrl: "https://openrouter.ai/api",
        bearer: true,
        headers: { "http-referer": "https://example.test" },
        fetchImpl,
      }).createStream([{ role: "user", content: "hi" }], []),
    );
    expect(seen[0]!.url).toBe("https://openrouter.ai/api/v1/messages");
    expect(seen[0]!.headers.get("authorization")).toBe("Bearer sk-or-1");
    expect(seen[0]!.headers.get("x-api-key")).toBeNull();
    expect(seen[0]!.headers.get("http-referer")).toBe("https://example.test");
  });

  it("keeps the thinking budget below max_tokens — they share the ceiling", async () => {
    // A budget at or above the ceiling leaves no room to answer, and the turn
    // ends mid-thought.
    const { seen, fetchImpl } = recorder(ANTHROPIC_TEXT_TURN);
    await collect(
      createAnthropicProvider({
        apiKey: "k",
        model: "m",
        maxTokens: 4_000,
        effort: "max",
        fetchImpl,
      }).createStream([{ role: "user", content: "hi" }], []),
    );
    const thinking = seen[0]!.body.thinking as { budget_tokens: number };
    expect(thinking.budget_tokens).toBeLessThan(4_000);
  });

  it("sends no thinking block at effort none, and always a max_tokens", async () => {
    const { seen, fetchImpl } = recorder(ANTHROPIC_TEXT_TURN);
    await collect(
      createAnthropicProvider({ apiKey: "k", model: "m", effort: "none", fetchImpl }).createStream(
        [{ role: "user", content: "hi" }],
        [],
      ),
    );
    expect(seen[0]!.body.thinking).toBeUndefined();
    expect(seen[0]!.body.max_tokens).toBeGreaterThan(0);
  });
});

describe("anthropic thinking, per Claude model", () => {
  // Documented (Anthropic per-model table, read 2026-09-27), never measured
  // live: which `thinking.type` each model accepts, what it does with none,
  // and where a non-default temperature is a 400 on every request.
  const sent = async (model: string, effort?: Effort, perCallModel?: string) => {
    const { seen, fetchImpl } = recorder(ANTHROPIC_TEXT_TURN);
    await collect(
      createAnthropicProvider({ apiKey: "k", model, fetchImpl }).createStream(
        [{ role: "user", content: "hi" }],
        [],
        {
          temperature: 0.3,
          ...(effort ? { effort } : {}),
          ...(perCallModel ? { model: perCallModel } : {}),
        },
      ),
    );
    const body = seen[0]!.body;
    return {
      thinking: body.thinking,
      output_config: body.output_config,
      temperature: body.temperature,
    };
  };
  const adaptive = (effort: string) => ({
    thinking: { type: "adaptive" },
    output_config: { effort },
  });
  const graded = ["low", "medium", "high", "max"] as const;
  const weather: ToolDefinition = {
    name: "weather",
    description: "Weather for a city",
    inputSchema: { type: "object", properties: { city: { type: "string" } } },
  };

  it("has no off on an always-on model, so none is the lowest effort", async () => {
    // `enabled` and `disabled` are both 400s here. Silence runs the model's
    // default effort, which is exactly what `none` exists to refuse.
    for (const model of ["claude-fable-5-1", "claude-opus-5-5", "claude-mythos-preview"]) {
      expect(await sent(model)).toEqual({});
      expect(await sent(model, "none")).toEqual({ output_config: { effort: "low" } });
      for (const effort of graded) expect(await sent(model, effort)).toEqual(adaptive(effort));
    }
  });

  it("turns Sonnet 5 off out loud, because it thinks by default", async () => {
    expect(await sent("claude-sonnet-5")).toEqual({});
    expect(await sent("claude-sonnet-5", "none")).toEqual({ thinking: { type: "disabled" } });
    for (const effort of graded) {
      expect(await sent("claude-sonnet-5", effort)).toEqual(adaptive(effort));
    }
  });

  it("turns Sonnet 5.5's up-front thinking off with between_tools, its lowest setting", async () => {
    // `disabled` is a 400 on Sonnet 5.5. `between_tools` holds at effort high
    // or below, and high is its default, so no effort rides beside it.
    expect(await sent("claude-sonnet-5-5")).toEqual({});
    expect(await sent("claude-sonnet-5-5", "none")).toEqual({
      thinking: { type: "between_tools" },
    });
    for (const effort of graded) {
      expect(await sent("claude-sonnet-5-5", effort)).toEqual(adaptive(effort));
    }
  });

  it("keeps Opus 5 thinking at low for none, not disabled", async () => {
    // Opus 5 accepts `disabled`, but with it the model can write a tool call
    // into its text instead of a tool_use block. That call never runs.
    expect(await sent("claude-opus-5")).toEqual({});
    expect(await sent("claude-opus-5", "none")).toEqual({ output_config: { effort: "low" } });
    for (const effort of graded) {
      expect(await sent("claude-opus-5", effort)).toEqual(adaptive(effort));
    }
  });

  it("says nothing for none where thinking is off by default", async () => {
    // Opus 4.7 and 4.8 reject a non-default temperature on every request; the
    // 4.6 models still take one while thinking is off.
    expect(await sent("claude-opus-4-8", "none")).toEqual({});
    expect(await sent("claude-opus-4-8", "high")).toEqual(adaptive("high"));
    for (const model of ["claude-opus-4-6", "claude-sonnet-4-6"]) {
      expect(await sent(model)).toEqual({ temperature: 0.3 });
      expect(await sent(model, "none")).toEqual({ temperature: 0.3 });
      for (const effort of graded) expect(await sent(model, effort)).toEqual(adaptive(effort));
    }
  });

  it("keeps a thinking budget where extended thinking is the only mode", async () => {
    // Claude 4.5 and older reject `adaptive`. Every non-Claude id on this wire
    // keeps the same bytes too: those endpoints' dialects are their own.
    for (const model of [
      "claude-haiku-4-5",
      "claude-opus-4-5-20251101",
      "claude-sonnet-4-20250514",
      "MiniMax-M3",
    ]) {
      expect(await sent(model)).toEqual({ temperature: 0.3 });
      expect(await sent(model, "none")).toEqual({ temperature: 0.3 });
      expect(await sent(model, "low")).toEqual({
        thinking: { type: "enabled", budget_tokens: 2_048 },
      });
    }
  });

  it("thinks on the first request of a tool loop on Claude 4.5, and not on the ones after", async () => {
    // Documented (Anthropic Thinking page, read 2026-09-27): in extended mode
    // the final assistant turn of a thinking request must open with a thinking
    // block, and this adapter sends none back. A request that turns thinking
    // off mid-turn is documented not to error. Adaptive mode has no such rule.
    const ask: ChatMessage = { role: "user", content: "Weather in Paris?" };
    const call: ChatMessage = {
      role: "assistant",
      content: "",
      reasoning: "The user wants the weather.",
      toolCalls: [{ id: "toolu_1", name: "weather", arguments: '{"city":"Paris"}' }],
    };
    const result: ChatMessage = {
      role: "tool",
      toolCallId: "toolu_1",
      name: "weather",
      content: "20°C, sunny",
    };
    const answer: ChatMessage = { role: "assistant", content: "It's 20°C and sunny." };
    const next: ChatMessage = { role: "user", content: "And tomorrow?" };

    // The loop's two requests, then the first request of the next turn.
    const loop = async (model: string) => {
      const { seen, fetchImpl } = recorder(ANTHROPIC_TEXT_TURN);
      const provider = createAnthropicProvider({ apiKey: "k", model, fetchImpl });
      for (const history of [[ask], [ask, call, result], [ask, call, result, answer, next]]) {
        await collect(
          provider.createStream(history, [weather], { effort: "low", temperature: 0.3 }),
        );
      }
      return seen.map(({ body }) => ({
        thinking: body.thinking,
        output_config: body.output_config,
        temperature: body.temperature,
      }));
    };
    const budget = { thinking: { type: "enabled", budget_tokens: 2_048 } };

    for (const model of ["claude-haiku-4-5", "claude-sonnet-4-5-20250929"]) {
      expect(await loop(model)).toEqual([budget, { temperature: 0.3 }, budget]);
    }
    const low = adaptive("low");
    expect(await loop("claude-sonnet-4-6")).toEqual([low, low, low]);
    expect(await loop("MiniMax-M3")).toEqual([budget, budget, budget]);
  });

  it("lets a forced tool choice win over the thinking budget on Claude 4.5", async () => {
    // Documented (Anthropic Thinking page, read 2026-09-27), verbatim: "Using
    // `tool_choice: {"type": "any"}` or `tool_choice: {"type": "tool", "name":
    // "..."}` results in an error because these options force tool use, which
    // is incompatible with manual extended thinking." The caller asked for the
    // tool, so the request goes without thinking. `auto` and `none` still think.
    const forced = async (model: string, toolChoice: ToolChoice) => {
      const { seen, fetchImpl } = recorder(ANTHROPIC_TEXT_TURN);
      await collect(
        createAnthropicProvider({ apiKey: "k", model, fetchImpl }).createStream(
          [{ role: "user", content: "Weather in Paris?" }],
          [weather],
          { effort: "low", temperature: 0.3, toolChoice },
        ),
      );
      const body = seen[0]!.body;
      return {
        thinking: body.thinking,
        output_config: body.output_config,
        temperature: body.temperature,
        tool_choice: body.tool_choice,
      };
    };
    const budget = { thinking: { type: "enabled", budget_tokens: 2_048 } };
    const any = { tool_choice: { type: "any" } };
    const named = { tool_choice: { type: "tool", name: "weather" } };

    for (const model of ["claude-haiku-4-5", "claude-opus-4-5-20251101"]) {
      expect(await forced(model, "required")).toEqual({ ...any, temperature: 0.3 });
      expect(await forced(model, { name: "weather" })).toEqual({ ...named, temperature: 0.3 });
      expect(await forced(model, "auto")).toEqual(budget);
      expect(await forced(model, "none")).toEqual({ ...budget, tool_choice: { type: "none" } });
    }
    // Adaptive thinking takes a forced tool on these, and no other vendor's
    // dialect is this adapter's to change.
    expect(await forced("claude-sonnet-4-6", "required")).toEqual({ ...adaptive("low"), ...any });
    expect(await forced("MiniMax-M3", { name: "weather" })).toEqual({ ...budget, ...named });
  });

  it("never forces a tool on a model that refuses one, and offers only the tool it named", async () => {
    // Documented (Anthropic Thinking page, read 2026-10-01): Opus 5.5, Sonnet
    // 5.5, Fable 5.1 and Mythos 5.1 "reject forced tool use on every request
    // with a 400 error. On those models, use `tool_choice: {"type": "auto"}`".
    // A Claude id this table does not know is treated as the newest.
    const clock: ToolDefinition = {
      name: "clock",
      description: "The time in a city",
      inputSchema: { type: "object", properties: { city: { type: "string" } } },
    };
    const offered = async (model: string, toolChoice: ToolChoice) => {
      const { seen, fetchImpl } = recorder(ANTHROPIC_TEXT_TURN);
      await collect(
        createAnthropicProvider({ apiKey: "k", model, fetchImpl }).createStream(
          [{ role: "user", content: "Weather in Paris?" }],
          [weather, clock],
          { toolChoice },
        ),
      );
      const body = seen[0]!.body;
      const tools = body.tools as { name: string }[] | undefined;
      return { tool_choice: body.tool_choice, tools: tools?.map((tool) => tool.name) };
    };
    const both = ["weather", "clock"];

    for (const model of [
      "claude-opus-5-5",
      "claude-sonnet-5-5",
      "claude-fable-5-1",
      "claude-mythos-5-1-20260901",
      "claude-opus-7",
    ]) {
      expect(await offered(model, "required")).toEqual({ tools: both });
      expect(await offered(model, { name: "clock" })).toEqual({ tools: ["clock"] });
      expect(await offered(model, "none")).toEqual({ tool_choice: { type: "none" }, tools: both });
    }
    for (const model of ["claude-fable-5", "claude-opus-5", "claude-sonnet-5", "claude-opus-4-8"]) {
      expect(await offered(model, "required")).toEqual({
        tool_choice: { type: "any" },
        tools: both,
      });
      expect(await offered(model, { name: "clock" })).toEqual({
        tool_choice: { type: "tool", name: "clock" },
        tools: both,
      });
    }
  });

  it("treats a Claude id it does not know as always on", async () => {
    // Every Claude since Opus 4.7 rejects `enabled`, and the newest reject
    // `disabled` too. Low effort is accepted by every model that thinks
    // adaptively, so it is the one `none` a future model cannot refuse.
    expect(await sent("claude-opus-7")).toEqual({});
    expect(await sent("claude-opus-7", "none")).toEqual({ output_config: { effort: "low" } });
    expect(await sent("claude-opus-7", "max")).toEqual(adaptive("max"));
  });

  it("follows the model the request names, not the one the provider was built with", async () => {
    expect(await sent("MiniMax-M3", "none", "claude-sonnet-5")).toEqual({
      thinking: { type: "disabled" },
    });
    expect(await sent("claude-sonnet-5", "low", "claude-haiku-4-5")).toEqual({
      thinking: { type: "enabled", budget_tokens: 2_048 },
    });
  });
});

describe("toAnthropicMessages", () => {
  it("lifts system out and merges consecutive tool results into one user turn", () => {
    const messages: ChatMessage[] = [
      { role: "system", content: "be brief" },
      { role: "user", content: "search twice" },
      {
        role: "assistant",
        content: "",
        toolCalls: [
          { id: "a", name: "s", arguments: "{}" },
          { id: "b", name: "s", arguments: "{}" },
        ],
      },
      { role: "tool", toolCallId: "a", name: "s", content: "one" },
      { role: "tool", toolCallId: "b", name: "s", content: "two" },
    ];
    const { system, messages: out } = toAnthropicMessages(messages);

    // One cached block, not a bare string: Anthropic's caching is opt-in per
    // block, and this is the largest stable prefix an agent loop re-sends every
    // turn. A plain string here bills the whole system prompt at the full input
    // rate on every round, forever, and nothing fails to say so.
    expect(system).toEqual([
      { type: "text", text: "be brief", cache_control: { type: "ephemeral" } },
    ]);
    // The API requires the two results in a single user turn.
    const roles = (out as { role: string }[]).map((m) => m.role);
    expect(roles).toEqual(["user", "assistant", "user"]);
    expect((out[2] as { content: unknown[] }).content).toHaveLength(2);
  });

  it("does NOT replay reasoning — the blocks need signatures we never captured", () => {
    const { messages } = toAnthropicMessages([
      { role: "assistant", content: "hi", reasoning: "secret thoughts" },
    ]);
    expect(JSON.stringify(messages)).not.toContain("secret thoughts");
  });

  it("maps ids outside [A-Za-z0-9_-] the same way every time, without collisions", () => {
    // An opencode-go rotation hands Kimi's `functions.search:0` from chat
    // completions to Messages, whose id pattern refuses it with a 400.
    const call = (id: string) => ({ id, name: "s", arguments: "{}" });
    const history: ChatMessage[] = [
      { role: "assistant", content: "", toolCalls: [call("a.b"), call("a_b"), call("a:b")] },
      { role: "tool", toolCallId: "a:b", name: "s", content: "three" },
      { role: "tool", toolCallId: "a.b", name: "s", content: "one" },
      { role: "tool", toolCallId: "a_b", name: "s", content: "two" },
    ];
    const ids = (out: unknown[]) =>
      out.flatMap((m) =>
        (m as { content: { id?: string; tool_use_id?: string }[] }).content.map(
          (block) => block.id ?? block.tool_use_id,
        ),
      );
    const { messages } = toAnthropicMessages(history);

    // First come keeps the clean form; a later id that cleans to a taken one
    // moves, never an earlier one. Each result follows its own call.
    expect(ids(messages)).toEqual(["a_b", "a_b_2", "a_b_3", "a_b_3", "a_b", "a_b_2"]);
    expect(toAnthropicMessages(history)).toEqual({ messages });
  });

  it("sends an image as a base64 source block", () => {
    const { messages } = toAnthropicMessages([
      { role: "user", content: [{ type: "image", mimeType: "image/png", data: "AAA" }] },
    ]);
    expect(messages).toEqual([
      {
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: "image/png", data: "AAA" } },
        ],
      },
    ]);
  });
});

describe("anthropic prompt caching", () => {
  type Block = Record<string, unknown>;
  interface Body {
    system?: Block[];
    messages: { role: string; content: Block[] }[];
  }
  const search: ToolDefinition[] = [
    { name: "search", description: "search", inputSchema: { type: "object" } },
  ];

  /** The request body a call sends, as it went out. */
  async function sent(messages: ChatMessage[], tools = search): Promise<Body> {
    const { seen, fetchImpl } = recorder(ANTHROPIC_TEXT_TURN);
    const provider = createAnthropicProvider({ apiKey: "k", model: "claude-sonnet-5", fetchImpl });
    await collect(provider.createStream(messages, tools));
    const { system, messages: wire } = seen[0]!.body;
    return { ...(Array.isArray(system) ? { system } : {}), messages: wire as Body["messages"] };
  }

  /** Where each cache marker sits: `system.i`, or `messages.i.j` for block j of message i. */
  const markers = (body: Body): string[] => [
    ...(body.system ?? []).flatMap((block, i) => ("cache_control" in block ? [`system.${i}`] : [])),
    ...body.messages.flatMap((message, i) =>
      message.content.flatMap((block, j) =>
        "cache_control" in block ? [`messages.${i}.${j}`] : [],
      ),
    ),
  ];

  it("caches a tool loop at its newest message and where the request before it ended", async () => {
    // Only tools and system came from cache before: every turn billed the
    // whole conversation again at the full input rate.
    const call = (id: string): ChatMessage => ({
      role: "assistant",
      content: "",
      toolCalls: [{ id, name: "search", arguments: '{"q":"cats"}' }],
    });
    const result = (id: string): ChatMessage => ({
      role: "tool",
      toolCallId: id,
      name: "search",
      content: "3 cats",
    });
    const first: ChatMessage[] = [
      { role: "system", content: "be brief" },
      { role: "user", content: "find cats" },
    ];
    const second = [...first, call("call_1"), result("call_1")];
    const third = [...second, call("call_2"), result("call_2")];
    const bodies = [await sent(first), await sent(second), await sent(third)];

    // Each turn's newest marker is where the next turn's second marker goes,
    // so that turn reads the entry exactly, however much it added.
    expect(bodies.map(markers)).toEqual([
      ["system.0", "messages.0.0"],
      ["system.0", "messages.0.0", "messages.2.0"],
      ["system.0", "messages.2.0", "messages.4.0"],
    ]);
    // The API takes at most four.
    for (const body of bodies) expect(markers(body).length).toBeLessThanOrEqual(4);
    // Invariant 14: the longer history sends the shorter one's messages plus
    // what is new. Only the markers moved, and a moved marker is not a changed
    // prefix.
    const unmarked = (body: Body): unknown[] =>
      JSON.parse(JSON.stringify(body.messages), (key: string, value: unknown) =>
        key === "cache_control" ? undefined : value,
      );
    for (let n = 1; n < bodies.length; n++) {
      const before = unmarked(bodies[n - 1]!);
      expect(unmarked(bodies[n]!).slice(0, before.length)).toEqual(before);
    }
  });

  it("marks no message on a one-shot, and marks a chat without tools once it has a reply", async () => {
    // No tools and no assistant turn: a title, a summary, one question. A
    // marker on its message would pay the 1.25x write for an entry no second
    // request reads. The system marker stays.
    const once = await sent(
      [
        { role: "system", content: "be brief" },
        { role: "user", content: "name this chat" },
      ],
      [],
    );
    expect(markers(once)).toEqual(["system.0"]);
    // With no system message either, it carries no marker at all.
    expect(markers(await sent([{ role: "user", content: "summarize" }], []))).toEqual([]);

    const chat = await sent(
      [
        { role: "user", content: "my name is Ana" },
        { role: "assistant", content: "Hello, Ana." },
        { role: "user", content: "what is my name?" },
      ],
      [],
    );
    expect(markers(chat)).toEqual(["messages.0.0", "messages.2.0"]);
  });

  it("walks a marker back past text that can't carry one, or leaves the message unmarked", async () => {
    // Empty text can't carry a marker, and the API refuses text of only
    // whitespace, so the marker goes on the last block before it that can.
    const picture = await sent([
      {
        role: "user",
        content: [
          { type: "text", text: "what is this?" },
          { type: "image", mimeType: "image/png", data: "AAA" },
          { type: "text", text: "" },
        ],
      },
    ]);
    expect(markers(picture)).toEqual(["messages.0.1"]);

    // Nothing in the newest message can carry one, so it gets none, and the
    // marker where the last request ended still goes out.
    const blank = await sent([
      { role: "user", content: "find cats" },
      { role: "assistant", content: "On it." },
      { role: "user", content: " " },
    ]);
    expect(markers(blank)).toEqual(["messages.0.0"]);
  });

  it("sends one system block per system message, in order, the marker on the last", async () => {
    // A decorator over a Provider can only add a system message. A line it
    // puts first now reaches the wire as its own first block, not as the start
    // of one joined block. A blank message gets no block: alone, Anthropic
    // refuses it.
    const messages: ChatMessage[] = [
      { role: "system", content: "First line." },
      { role: "system", content: "  " },
      { role: "system", content: "You are terse." },
      { role: "user", content: "hi" },
    ];
    const blocks = [
      { type: "text", text: "First line." },
      { type: "text", text: "You are terse.", cache_control: { type: "ephemeral" } },
    ];
    expect((await sent(messages, [])).system).toEqual(blocks);
    expect(toAnthropicMessages(messages).system).toEqual(blocks);
  });
});

// ── OpenAI shape ──────────────────────────────────────────────────────────

const OPENAI_TEXT_TURN = [
  j({ choices: [{ delta: { content: "Hel" } }] }),
  j({ choices: [{ delta: { content: "lo" } }] }),
  j({ choices: [{ delta: {}, finish_reason: "stop" }] }),
  j({
    choices: [],
    usage: {
      prompt_tokens: 1_000,
      completion_tokens: 20,
      prompt_tokens_details: { cached_tokens: 800 },
    },
  }),
];

describe("openai-shape adapter", () => {
  it("streams content deltas and a finish reason", async () => {
    const { fetchImpl } = recorder(OPENAI_TEXT_TURN);
    const provider = createOpenAIProvider({ apiKey: "k", model: "gpt-5.6", fetchImpl });
    const chunks = await collect(provider.createStream([{ role: "user", content: "hi" }], []));
    expect(chunks.filter((c) => c.content).map((c) => c.content)).toEqual(["Hel", "lo"]);
    expect(chunks.find((c) => c.type === "finish")?.finishReason).toBe("stop");
  });

  it("serves any endpoint speaking the dialect — a base url and gateway headers", async () => {
    // The sibling of the Anthropic-shape test above. Same package, same two
    // fields, and a trailing slash on the base url must not double the one
    // `apiUrl` adds — a `//v1/chat/completions` is a 404 on most gateways.
    const { seen, fetchImpl } = recorder(OPENAI_TEXT_TURN);
    await collect(
      createOpenAIProvider({
        apiKey: "sk-or-1",
        model: "glm-5",
        baseUrl: "https://openrouter.ai/api/",
        headers: { "http-referer": "https://example.test" },
        fetchImpl,
      }).createStream([{ role: "user", content: "hi" }], []),
    );
    expect(seen[0]!.url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(seen[0]!.headers.get("authorization")).toBe("Bearer sk-or-1");
    expect(seen[0]!.headers.get("http-referer")).toBe("https://example.test");
  });

  describe("app attribution (OpenRouter)", () => {
    it("sends HTTP-Referer and X-Title from siteUrl/siteName on the OpenAI shape", async () => {
      const { seen, fetchImpl } = recorder(OPENAI_TEXT_TURN);
      await collect(
        createOpenAIProvider({
          apiKey: "sk-or-1",
          model: "glm-5",
          baseUrl: "https://openrouter.ai/api",
          siteUrl: "https://example.test",
          siteName: "Example",
          fetchImpl,
        }).createStream([{ role: "user", content: "hi" }], []),
      );
      expect(seen[0]!.headers.get("http-referer")).toBe("https://example.test");
      expect(seen[0]!.headers.get("x-title")).toBe("Example");
    });

    it("sends HTTP-Referer and X-Title from siteUrl/siteName on the Anthropic shape", async () => {
      const { seen, fetchImpl } = recorder(ANTHROPIC_TEXT_TURN);
      await collect(
        createAnthropicProvider({
          apiKey: "sk-or-1",
          model: "glm-5",
          baseUrl: "https://openrouter.ai/api",
          bearer: true,
          siteUrl: "https://example.test",
          siteName: "Example",
          fetchImpl,
        }).createStream([{ role: "user", content: "hi" }], []),
      );
      expect(seen[0]!.headers.get("http-referer")).toBe("https://example.test");
      expect(seen[0]!.headers.get("x-title")).toBe("Example");
    });

    it("sends nothing when no app is named", async () => {
      const { seen, fetchImpl } = recorder(OPENAI_TEXT_TURN);
      await collect(
        createOpenAIProvider({
          apiKey: "sk-or-1",
          model: "glm-5",
          baseUrl: "https://openrouter.ai/api",
          fetchImpl,
        }).createStream([{ role: "user", content: "hi" }], []),
      );
      expect(seen[0]!.headers.get("http-referer")).toBeNull();
      expect(seen[0]!.headers.get("x-title")).toBeNull();
    });

    it("an explicit headers entry wins over siteUrl/siteName, case-insensitively", async () => {
      const { seen, fetchImpl } = recorder(OPENAI_TEXT_TURN);
      await collect(
        createOpenAIProvider({
          apiKey: "sk-or-1",
          model: "glm-5",
          baseUrl: "https://openrouter.ai/api",
          siteUrl: "https://example.test",
          siteName: "Example",
          headers: { "http-referer": "https://override.test", "X-Title": "Override" },
          fetchImpl,
        }).createStream([{ role: "user", content: "hi" }], []),
      );
      expect(seen[0]!.headers.get("http-referer")).toBe("https://override.test");
      expect(seen[0]!.headers.get("x-title")).toBe("Override");
    });

    it("an explicit X-OpenRouter-Title suppresses the default X-Title", async () => {
      const { seen, fetchImpl } = recorder(OPENAI_TEXT_TURN);
      await collect(
        createOpenAIProvider({
          apiKey: "sk-or-1",
          model: "glm-5",
          baseUrl: "https://openrouter.ai/api",
          siteName: "Example",
          headers: { "X-OpenRouter-Title": "Alias" },
          fetchImpl,
        }).createStream([{ role: "user", content: "hi" }], []),
      );
      expect(seen[0]!.headers.get("x-title")).toBeNull();
      expect(seen[0]!.headers.get("x-openrouter-title")).toBe("Alias");
    });
  });

  it("takes cached_tokens as a SUBSET — no reconciling on this shape", async () => {
    const { fetchImpl } = recorder(OPENAI_TEXT_TURN);
    const provider = createOpenAIProvider({ apiKey: "k", model: "gpt-5.6", fetchImpl });
    const chunks = await collect(provider.createStream([{ role: "user", content: "hi" }], []));
    expect(chunks.find((c) => c.type === "usage")?.usage).toEqual({
      inputTokens: 1_000,
      cachedInputTokens: 800,
      outputTokens: 20,
    });
  });

  it("always asks for usage — without it every call silently costs zero", async () => {
    const { seen, fetchImpl } = recorder(OPENAI_TEXT_TURN);
    await collect(
      createOpenAIProvider({ apiKey: "k", model: "m", fetchImpl }).createStream(
        [{ role: "user", content: "hi" }],
        [],
      ),
    );
    expect(seen[0]!.body.stream_options).toEqual({ include_usage: true });
  });

  it("maps both reasoning field names to the same thing", async () => {
    const { fetchImpl } = recorder([
      j({ choices: [{ delta: { reasoning_content: "deepseek says" } }] }),
      j({ choices: [{ delta: { reasoning: "openrouter says" } }] }),
    ]);
    const provider = createOpenAIProvider({ apiKey: "k", model: "m", fetchImpl });
    const chunks = await collect(provider.createStream([{ role: "user", content: "hi" }], []));
    expect(chunks.map((c) => c.reasoning)).toEqual(["deepseek says", "openrouter says"]);
  });

  it("assembles fragmented tool calls, defaulting an omitted index", async () => {
    // Several gateways omit `index` on single-tool turns.
    const { fetchImpl } = recorder([
      j({
        choices: [
          {
            delta: { tool_calls: [{ id: "call_1", function: { name: "search", arguments: "" } }] },
          },
        ],
      }),
      j({ choices: [{ delta: { tool_calls: [{ function: { arguments: '{"q":"x"}' } }] } }] }),
      j({ choices: [{ delta: {}, finish_reason: "tool_calls" }] }),
    ]);
    const provider = createOpenAIProvider({ apiKey: "k", model: "m", fetchImpl });
    const chunks = await collect(provider.createStream([{ role: "user", content: "hi" }], []));

    const calls = chunks.flatMap((c) => c.toolCalls ?? []);
    expect(calls.every((c) => c.index === 0)).toBe(true);
    expect(calls.map((c) => c.arguments ?? "").join("")).toBe('{"q":"x"}');
    expect(chunks.find((c) => c.type === "finish")?.finishReason).toBe("tool_calls");
  });

  it("sends the OpenRouter route pin only when asked", async () => {
    const pinned = recorder(OPENAI_TEXT_TURN);
    await collect(
      createOpenAIProvider({
        apiKey: "k",
        model: "m",
        providerOrder: ["deepinfra"],
        fetchImpl: pinned.fetchImpl,
      }).createStream([{ role: "user", content: "hi" }], []),
    );
    expect(pinned.seen[0]!.body.provider).toEqual({
      order: ["deepinfra"],
      allow_fallbacks: true,
    });

    const plain = recorder(OPENAI_TEXT_TURN);
    await collect(
      createOpenAIProvider({ apiKey: "k", model: "m", fetchImpl: plain.fetchImpl }).createStream(
        [{ role: "user", content: "hi" }],
        [],
      ),
    );
    expect(plain.seen[0]!.body.provider).toBeUndefined();
  });

  it("auto-pins OpenRouter calls to the first-party vendor host for prompt caching", async () => {
    const autoPinned = recorder(OPENAI_TEXT_TURN);
    await collect(
      createOpenAIProvider({
        apiKey: "k",
        model: "z-ai/glm-5.3-flash",
        baseUrl: "https://openrouter.ai/api/v1",
        fetchImpl: autoPinned.fetchImpl,
      }).createStream([{ role: "user", content: "hi" }], []),
    );
    expect(autoPinned.seen[0]!.body.provider).toEqual({
      order: ["z-ai"],
      allow_fallbacks: true,
    });
  });

  it("sends OpenRouter's data_collection, pin or no pin, and never to another host", async () => {
    // A promise in an app's privacy policy ("hosts that do not train on it")
    // is this one key. It has to ride an unpinned call too, where no provider
    // block was built before, and a preset connection has to pass it through.
    const send = async (config: Partial<Parameters<typeof createOpenAIProvider>[0]>) => {
      const { seen, fetchImpl } = recorder(OPENAI_TEXT_TURN);
      await collect(
        createOpenAIProvider({
          apiKey: "k",
          model: "xiaomi/mimo-v2.6-flash",
          baseUrl: "https://openrouter.ai/api",
          dataCollection: "deny",
          fetchImpl,
          ...config,
        }).createStream([{ role: "user", content: "hi" }], []),
      );
      return seen[0]!.body;
    };

    expect((await send({})).provider).toEqual({ data_collection: "deny" });
    expect((await send({ model: "z-ai/glm-5.3-flash" })).provider).toEqual({
      order: ["z-ai"],
      allow_fallbacks: true,
      data_collection: "deny",
    });
    expect((await send({ providerOrder: ["deepinfra"] })).provider).toEqual({
      order: ["deepinfra"],
      allow_fallbacks: true,
      data_collection: "deny",
    });
    expect(await send({ baseUrl: "https://api.deepseek.com" })).not.toHaveProperty("provider");

    const preset = recorder(OPENAI_TEXT_TURN);
    await collect(
      createPresetProvider("openrouter", {
        apiKey: "k",
        model: "xiaomi/mimo-v2.6-flash",
        dataCollection: "deny",
        fetchImpl: preset.fetchImpl,
      }).createStream([{ role: "user", content: "hi" }], []),
    );
    expect(preset.seen[0]!.body.provider).toEqual({ data_collection: "deny" });
  });

  it("keeps a strict OpenRouter host order and the requested reasoning off switch", async () => {
    const { seen, fetchImpl } = recorder(OPENAI_TEXT_TURN);
    const config = {
      apiKey: "k",
      model: "deepseek/deepseek-v4-flash",
      baseUrl: "https://openrouter.ai/api",
      id: "openrouter",
      allowProviderFallbacks: false,
      openRouterDisableReasoning: true,
      fetchImpl,
    };
    const messages: ChatMessage[] = [{ role: "user", content: "hi" }];
    const ordered = createOpenAIProvider({ ...config, providerOrder: ["deepinfra", "together"] });
    await collect(ordered.createStream(messages, [], { effort: "none" }));
    expect(seen[0]!.body).toMatchObject({
      provider: { order: ["deepinfra", "together"], allow_fallbacks: false },
      reasoning: { enabled: false },
    });
    await collect(ordered.createStream(messages, []));
    expect(seen[1]!.body).not.toHaveProperty("reasoning");
    for (const invalid of [config, { ...config, providerOrder: [" "] }]) {
      await expect(
        collect(createOpenAIProvider(invalid).createStream(messages, [])),
      ).rejects.toMatchObject({ kind: "invalid" });
    }
    expect(seen).toHaveLength(2);
  });

  it("sends NO routing block without a pin — never an empty order array", async () => {
    // An empty `order` on the wire is not "no preference", it is a preference
    // for nothing, and nothing above the adapter can see the difference: one
    // reads as default routing and the other as wrong routing.
    for (const providerOrder of [undefined, []]) {
      const { seen, fetchImpl } = recorder([j({ choices: [] })]);
      await collect(
        createOpenAIProvider({
          apiKey: "k",
          model: "m",
          id: "openrouter",
          fetchImpl,
          ...(providerOrder ? { providerOrder } : {}),
        }).createStream([{ role: "user", content: "hi" }], []),
      );
      expect(seen[0]!.body).not.toHaveProperty("provider");
    }
  });

  it("surfaces a non-2xx through the shared classifier", async () => {
    const { fetchImpl } = recorder([], 429);
    const provider = createOpenAIProvider({ apiKey: "k", model: "m", fetchImpl });
    await expect(
      collect(provider.createStream([{ role: "user", content: "hi" }], [])),
    ).rejects.toMatchObject({ kind: "rate" });
  });
});

describe("toOpenAIMessages", () => {
  it("sends '' rather than null beside tool_calls — several gateways reject null", () => {
    const [message] = toOpenAIMessages([
      { role: "assistant", content: "", toolCalls: [{ id: "a", name: "s", arguments: "{}" }] },
    ]) as Record<string, unknown>[];
    expect(message!.content).toBe("");
    expect(message!.tool_calls).toHaveLength(1);
  });

  it("replays reasoning_content when the history carries it", () => {
    const [message] = toOpenAIMessages([
      { role: "assistant", content: "hi", reasoning: "because" },
    ]) as Record<string, unknown>[];
    expect(message!.reasoning_content).toBe("because");
  });

  it("carries images as data URIs", () => {
    const [message] = toOpenAIMessages([
      {
        role: "user",
        content: [
          { type: "text", text: "what is this" },
          { type: "image", mimeType: "image/png", data: "AAA" },
        ],
      },
    ]) as Record<string, unknown>[];
    const parts = message!.content as { type: string; image_url?: { url: string } }[];
    expect(parts[1]!.image_url!.url).toBe("data:image/png;base64,AAA");
  });
});

describe("effortParams", () => {
  // One knob, three incompatible spellings. The contract behind a silent
  // production failure: GLM 5.3 Flash through OpenRouter answers
  // 400 "Reasoning is mandatory for this endpoint and cannot be disabled."
  // `none` is a legal effort everywhere else, so nothing above the wire can
  // see it — these are that check.
  it("never sends OpenRouter's `reasoning.enabled` switch or a disabled marker", () => {
    for (const model of [
      undefined,
      "z-ai/glm-5.3-flash",
      "openai/gpt-5-mini",
      "xiaomi/mimo-v2.6-flash",
    ]) {
      for (const effort of EFFORTS) {
        const params = effortParams("openrouter", effort, model);
        expect(JSON.stringify(params)).not.toContain("disabled");
        expect(params).not.toHaveProperty("reasoning.enabled");
      }
    }
  });

  it("says none per model on OpenRouter, and names low/high/max verbatim", () => {
    // GLM 5.3 Flash refuses both explicit offs with a 400, and with the field
    // omitted 18 of 28 hosts thought (2026-09-26, a production classify body
    // sent to each host alone); `low` gave 0 reasoning tokens on every host
    // that answered it but Sail Research (1) and Wafer (inverted). So `none`
    // names `low` for it.
    expect(effortParams("openrouter", "none", "z-ai/glm-5.3-flash")).toEqual({
      reasoning: { effort: "low" },
    });
    // DeepSeek V4 Flash measured the reverse the same day: 0 reasoning tokens
    // with the field omitted, thinking at `low`. It keeps the omitted field.
    expect(effortParams("openrouter", "none", "deepseek/deepseek-v4-flash")).toEqual({});
    // V4.1 Flash 1214 is not the reverse: 28 to 75 reasoning tokens with the
    // field omitted, 0 on 12 of 12 calls with `none` (2026-12-17, no host pinned).
    expect(effortParams("openrouter", "none", "deepseek/deepseek-v4.1-flash-1214")).toEqual({
      reasoning: { effort: "none" },
    });
    // No model given: today's request, unchanged.
    expect(effortParams("openrouter", "none")).toEqual({});
    // MiMo v2.6 Flash thinks with the field omitted and takes an explicit off
    // (2026-09-27, one pinned host, two runs per cell). An id nobody measured
    // sends nothing: an off would be a 400 on a mandatory-reasoning model.
    expect(effortParams("openrouter", "none", "xiaomi/mimo-v2.6-flash")).toEqual({
      reasoning: { effort: "none" },
    });
    // gpt-5-mini refuses every off like GLM, and `minimal` is its floor: 0
    // reasoning tokens where `low` gave 64. The exact id only: gpt-5 and
    // gpt-5-nano were not measured.
    expect(effortParams("openrouter", "none", "openai/gpt-5-mini")).toEqual({
      reasoning: { effort: "minimal" },
    });
    for (const model of ["openai/gpt-5", "openai/gpt-5-nano", "vendor/unmeasured-model"]) {
      expect(effortParams("openrouter", "none", model)).toEqual({});
    }
    // Naming a level raises it; low/high/max ride as asked (`max` verbatim —
    // measured accepted on the live endpoint), whatever the model.
    for (const model of [undefined, "z-ai/glm-5.3-flash"]) {
      expect(effortParams("openrouter", "max", model)).toEqual({ reasoning: { effort: "max" } });
      expect(effortParams("openrouter", "high", model)).toEqual({ reasoning: { effort: "high" } });
      expect(effortParams("openrouter", "low", model)).toEqual({ reasoning: { effort: "low" } });
    }
  });

  it("keeps the real off switch where a model has one — DeepSeek defaults ON", () => {
    expect(effortParams("deepseek", "none")).toEqual({ thinking: { type: "disabled" } });
    expect(effortParams("deepseek", "medium")).toEqual({
      thinking: { type: "enabled" },
      reasoning_effort: "medium",
    });
  });

  it("never caps DeepSeek at the top — it auto-bumps the turns that need it", () => {
    // A graded level rides only when it asks for LESS. DeepSeek pushes a complex
    // agent or tool request past its own default, and naming the top tier caps
    // exactly those turns. `max` clamps to `high` first, so both land here.
    expect(effortParams("deepseek", "high")).toEqual({ thinking: { type: "enabled" } });
    expect(effortParams("deepseek", "max")).toEqual({ thinking: { type: "enabled" } });
  });

  it("names OpenAI's own off switch — `none` is a value, not an omission", () => {
    expect(effortParams("openai", "high")).toEqual({ reasoning_effort: "high" });
    // Sending nothing is not "do not think": GPT-5.1 defaults to `none`, but
    // gpt-5 and everything before it defaults to `medium`, and those tokens
    // come out of the answer's budget.
    expect(effortParams("openai", "none")).toEqual({ reasoning_effort: "none" });
    expect(effortParams("openai", "none", "gpt-5-mini")).toEqual({ reasoning_effort: "minimal" });
    expect(effortParams("openai", undefined, "gpt-5-mini")).toEqual({});
    expect(effortParams("off", "high")).toEqual({});
  });

  it("sends nothing at all when the caller never asked", () => {
    // Absent is not `none`: a knob the caller never touched stays the
    // provider's, whatever the model — GLM included, where `none` names `low`.
    for (const dialect of ["openai", "openrouter", "deepseek", "off"] as const) {
      expect(effortParams(dialect, undefined)).toEqual({});
      expect(effortParams(dialect, undefined, "z-ai/glm-5.3-flash")).toEqual({});
    }
  });

  it("picks the dialect from the provider id, over the wire", async () => {
    const seen = async (id: string, effort: Effort) => {
      const { seen: calls, fetchImpl } = recorder([j({ choices: [] })]);
      await collect(
        createOpenAIProvider({ apiKey: "k", model: "m", id, fetchImpl }).createStream(
          [{ role: "user", content: "hi" }],
          [],
          { effort },
        ),
      );
      return calls[0]!.body;
    };
    expect(await seen("openrouter", "none")).not.toHaveProperty("reasoning");
    expect(await seen("openrouter", "low")).toMatchObject({ reasoning: { effort: "low" } });
    expect(await seen("deepseek", "none")).toMatchObject({ thinking: { type: "disabled" } });
    expect(await seen("kimi", "high")).toMatchObject({ reasoning_effort: "high" });
  });
  it("says none to the model the request names, over the wire", async () => {
    const body = async (model: string, perCall?: string) => {
      const { seen: calls, fetchImpl } = recorder([j({ choices: [] })]);
      await collect(
        createOpenAIProvider({ apiKey: "k", model, id: "openrouter", fetchImpl }).createStream(
          [{ role: "user", content: "hi" }],
          [],
          { effort: "none", ...(perCall ? { model: perCall } : {}) },
        ),
      );
      return calls[0]!.body;
    };
    expect(await body("z-ai/glm-5.3-flash")).toMatchObject({ reasoning: { effort: "low" } });
    expect(await body("deepseek/deepseek-v4-flash")).not.toHaveProperty("reasoning");
    // A per-call model is the one the request names, so it is the one asked.
    expect(await body("deepseek/deepseek-v4-flash", "z-ai/glm-5.3-flash")).toMatchObject({
      reasoning: { effort: "low" },
    });
  });
});

describe("cached-token spellings", () => {
  it("reads DeepSeek's own field as well as the standard one", async () => {
    // Absent from every OpenAI SDK usage type, so nothing catches it but this.
    // Read only the standard name and a cached token bills at the full input
    // rate — on an agent loop that is most of the prompt, every round.
    const usage = async (record: Record<string, unknown>) => {
      const { fetchImpl } = recorder([j({ choices: [], usage: record })]);
      const chunks = await collect(
        createOpenAIProvider({ apiKey: "k", model: "m", fetchImpl }).createStream(
          [{ role: "user", content: "hi" }],
          [],
        ),
      );
      return chunks.find((c) => c.type === "usage")?.usage;
    };
    expect(
      await usage({ prompt_tokens: 1000, completion_tokens: 5, prompt_cache_hit_tokens: 900 }),
    ).toMatchObject({ inputTokens: 1000, cachedInputTokens: 900 });
    // Kimi's spelling — top level of `usage`.
    expect(
      await usage({ prompt_tokens: 1000, completion_tokens: 5, cached_tokens: 600 }),
    ).toMatchObject({ inputTokens: 1000, cachedInputTokens: 600 });
    expect(
      await usage({
        prompt_tokens: 1000,
        completion_tokens: 5,
        prompt_tokens_details: { cached_tokens: 700 },
      }),
    ).toMatchObject({ cachedInputTokens: 700 });
    expect(await usage({ prompt_tokens: 10, completion_tokens: 5 })).toMatchObject({
      cachedInputTokens: 0,
    });
  });
});

describe("provider-reported cost", () => {
  // OpenRouter's usage record, shaped as its API reference prints it. `cost` is
  // what the call was billed, in USD; one model id is served by many hosts at
  // different rates, so this number is the only one that knows which answered.
  const OPENROUTER_USAGE = {
    prompt_tokens: 1_200,
    completion_tokens: 40,
    total_tokens: 1_240,
    cost: 0.000196,
    is_byok: false,
    prompt_tokens_details: { cached_tokens: 1_000, audio_tokens: 0 },
    cost_details: {
      upstream_inference_cost: null,
      upstream_inference_prompt_cost: 0.000176,
      upstream_inference_completions_cost: 0.00002,
    },
    completion_tokens_details: { reasoning_tokens: 0 },
  };

  const usageFrom = async (
    record: Record<string, unknown>,
    baseUrl = "https://openrouter.ai/api",
    openRouterCost?: "reported",
  ) => {
    const { fetchImpl } = recorder([j({ choices: [], usage: record })]);
    const chunks = await collect(
      createOpenAIProvider({
        apiKey: "k",
        model: "m",
        baseUrl,
        fetchImpl,
        openRouterCost,
      }).createStream([{ role: "user", content: "hi" }], []),
    );
    return chunks.find((c) => c.type === "usage")?.usage;
  };

  it("reads the cost off the last frame of a streamed OpenRouter turn", async () => {
    // The wire as OpenRouter sends it: a keep-alive comment first, the usage
    // record on the final frame beside an empty choice, then `[DONE]`, and
    // reads that end mid-frame.
    const frame = (o: unknown) => `data: ${j(o)}\n\n`;
    const body = [
      ": OPENROUTER PROCESSING\n\n",
      frame({ choices: [{ index: 0, delta: { content: "Hi" }, finish_reason: null }] }),
      frame({ choices: [{ index: 0, delta: { content: "" }, finish_reason: "stop" }] }),
      frame({
        choices: [{ index: 0, delta: { content: "" }, finish_reason: null }],
        usage: OPENROUTER_USAGE,
      }),
      "data: [DONE]\n\n",
    ].join("");
    const bytes = new TextEncoder().encode(body);
    const cuts = [0, 7, Math.floor(bytes.length / 2), bytes.length - 20, bytes.length];
    const fetchImpl = (async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            for (let i = 0; i < cuts.length - 1; i += 1) {
              controller.enqueue(bytes.slice(cuts[i], cuts[i + 1]));
            }
            controller.close();
          },
        }),
        { status: 200 },
      )) as unknown as typeof fetch;

    const chunks = await collect(
      createPresetProvider("openrouter", {
        apiKey: "k",
        model: "z-ai/glm-5.3-flash",
        fetchImpl,
      }).createStream([{ role: "user", content: "hi" }], []),
    );
    expect(chunks.filter((c) => c.content).map((c) => c.content)).toEqual(["Hi"]);
    expect(chunks.filter((c) => c.type === "usage").map((c) => c.usage)).toEqual([
      {
        inputTokens: 1_200,
        cachedInputTokens: 1_000,
        outputTokens: 40,
        reasoningTokens: 0,
        reportedCostUsd: 0.000196,
      },
    ]);
  });

  it("reads a free call as 0, not as a missing cost", async () => {
    // A `:free` model bills nothing. Read as "no cost reported", the caller's
    // rate would price it as if it had been paid for.
    expect(await usageFrom({ ...OPENROUTER_USAGE, cost: 0 })).toMatchObject({
      reportedCostUsd: 0,
    });
  });

  it("does not trust a cost it cannot read as money", async () => {
    // A malformed field falls back to the caller's rate rather than billing
    // a nonsense number.
    for (const cost of [-0.01, "0.0002", null, undefined]) {
      expect(await usageFrom({ ...OPENROUTER_USAGE, cost })).not.toHaveProperty("reportedCostUsd");
    }
  });

  it("adds the upstream bill on a bring-your-own-key call", async () => {
    // With the caller's own provider key, `cost` is only OpenRouter's fee and
    // the inference itself is billed to that provider account. Taking `cost`
    // alone would under-report the call many times over.
    expect(
      await usageFrom({
        ...OPENROUTER_USAGE,
        is_byok: true,
        cost: 0.00001,
        cost_details: { upstream_inference_cost: 0.0002 },
      }),
    ).toMatchObject({ reportedCostUsd: 0.00021 });
    // No upstream figure means no full cost to report — the rate prices it.
    expect(
      await usageFrom({ ...OPENROUTER_USAGE, is_byok: true, cost_details: null }),
    ).not.toHaveProperty("reportedCostUsd");
  });

  it("can report only the gateway bill for an OpenRouter BYOK call", async () => {
    const byok = {
      ...OPENROUTER_USAGE,
      is_byok: true,
      cost: 0,
      cost_details: { upstream_inference_cost: 0.0002 },
    };
    expect(await usageFrom(byok, undefined, "reported")).toMatchObject({ reportedCostUsd: 0 });
    expect(await usageFrom(byok, "https://api.deepseek.com", "reported")).not.toHaveProperty(
      "reportedCostUsd",
    );
  });

  it.each(["https://api.deepseek.com", "https://openrouter.ai.example.org"])(
    "reads no dollar cost from %s",
    async (url) => {
      expect(await usageFrom(OPENROUTER_USAGE, url)).toEqual({
        inputTokens: 1_200,
        cachedInputTokens: 1_000,
        outputTokens: 40,
        reasoningTokens: 0,
      });
    },
  );
});

describe("what the OpenAI dialect cannot carry", () => {
  it("follows a tool's images with a user message — the tool role has no image slot", async () => {
    // Dropped instead, the turn reads as a tool that returned words about a
    // picture nobody was shown, and nothing anywhere reports a loss.
    const out = toOpenAIMessages([
      {
        role: "tool",
        toolCallId: "call_1",
        name: "screenshot",
        content: "captured",
        images: [{ type: "image", mimeType: "image/png", data: "AAAA" }],
      },
    ]);
    expect(out).toEqual([
      { role: "tool", tool_call_id: "call_1", content: "captured" },
      {
        role: "user",
        content: [{ type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } }],
      },
    ]);
  });

  it("holds the images until every parallel tool result has answered", async () => {
    // An assistant turn with parallel calls needs all its tool messages before
    // any user message. A user message wedged between two of them is a 400.
    const shot = (data: string): ImagePart => ({ type: "image", mimeType: "image/png", data });
    const url = (data: string) => ({
      type: "image_url",
      image_url: { url: `data:image/png;base64,${data}` },
    });
    const out = toOpenAIMessages([
      { role: "tool", toolCallId: "a", name: "shot", content: "one", images: [shot("AAAA")] },
      { role: "tool", toolCallId: "b", name: "read", content: "two" },
      { role: "tool", toolCallId: "c", name: "shot", content: "three", images: [shot("BBBB")] },
      { role: "user", content: "next" },
    ]);
    expect(out).toEqual([
      { role: "tool", tool_call_id: "a", content: "one" },
      { role: "tool", tool_call_id: "b", content: "two" },
      { role: "tool", tool_call_id: "c", content: "three" },
      { role: "user", content: [url("AAAA"), url("BBBB")] },
      { role: "user", content: "next" },
    ]);
  });

  it("asks for schema enforcement only where it exists, JSON mode everywhere else", async () => {
    // Schema enforcement is OpenAI's; the gateways offer JSON mode at best and
    // several answer a flat 400 to a `json_schema` block. The caller validates
    // either way, so this only decides whether the request is accepted at all.
    const format = async (id: string, jsonMode?: "schema" | "object") => {
      const { seen, fetchImpl } = recorder([j({ choices: [] })]);
      await collect(
        createOpenAIProvider({
          apiKey: "k",
          model: "m",
          id,
          fetchImpl,
          ...(jsonMode ? { jsonMode } : {}),
        }).createStream([{ role: "user", content: "hi" }], [], {
          json: { name: "out", schema: { type: "object" } },
        }),
      );
      return seen[0]!.body.response_format;
    };
    expect(await format("openai")).toMatchObject({ type: "json_schema" });
    expect(await format("deepseek")).toEqual({ type: "json_object" });
    expect(await format("openrouter")).toEqual({ type: "json_object" });
    // The override, for a gateway that does enforce schemas.
    expect(await format("my-gateway", "schema")).toMatchObject({ type: "json_schema" });
  });

  it("puts the schema in the prompt wherever it cannot be enforced", async () => {
    // `json_object` asks for valid JSON and says NOTHING about its shape, so on
    // its own it honours half of `opts.json`: the model returns syntactically
    // perfect JSON of a shape nobody asked for, and the caller's parse fails on
    // the happy path where no retry looks and no error is recorded. The seam
    // promises the schema reaches the model either way — the Anthropic adapter
    // has always kept that promise; this dialect did not.
    const body = async (id: string) => {
      const { seen, fetchImpl } = recorder([j({ choices: [] })]);
      await collect(
        createOpenAIProvider({ apiKey: "k", model: "m", id, fetchImpl }).createStream(
          [
            { role: "system", content: "be brief" },
            { role: "user", content: "hi" },
          ],
          [],
          { json: { name: "out", schema: { type: "object", properties: { hrn: {} } } } },
        ),
      );
      return seen[0]!.body.messages as { role: string; content: string }[];
    };

    const gateway = await body("deepseek");
    expect(JSON.stringify(gateway)).toContain("hrn");
    // Appended, never folded into the system prompt: the cache on this shape is
    // a PREFIX cache, so a per-call schema up front would invalidate the whole
    // conversation behind it every time the schema changed.
    expect(gateway[0]).toEqual({ role: "system", content: "be brief" });
    expect(gateway[gateway.length - 1]!.role).toBe("system");

    // Where the schema IS enforced it rides in response_format alone — no
    // second copy burning input tokens on every call.
    const enforced = await body("openai");
    expect(JSON.stringify(enforced)).not.toContain("hrn");
  });

  it("clears the response format off tool calls when the caller asks for it", async () => {
    // A pinned decoder cannot emit a tool call, and the models it happens to do
    // not report it — they narrate the call ("let me look that up") and the turn
    // ends. Measured 2026-09-07: z-ai/glm-5.3-flash 0/10 tool calls under a
    // response format, 8/8 without one. It stays a setting because the opposite
    // is just as real: qwen3.8-flash went 6/6 → 1/6 the same way.
    const tool: ToolDefinition = {
      name: "search",
      description: "look it up",
      inputSchema: { type: "object" },
    };
    const sent = async (jsonWithTools?: "response_format" | "prompt", withTools = true) => {
      const { seen, fetchImpl } = recorder([j({ choices: [] })]);
      await collect(
        createOpenAIProvider({
          apiKey: "k",
          model: "m",
          id: "openrouter",
          fetchImpl,
          ...(jsonWithTools ? { jsonWithTools } : {}),
        }).createStream([{ role: "user", content: "hi" }], withTools ? [tool] : [], {
          json: { name: "out", schema: { type: "object", properties: { hrn: {} } } },
        }),
      );
      const body = seen[0]!.body as { response_format?: unknown; messages: { role: string }[] };
      return { format: body.response_format, messages: body.messages };
    };

    const carried = await sent("prompt");
    expect(carried.format).toBeUndefined();
    // The schema still reaches the model — the one way nothing can suppress.
    expect(JSON.stringify(carried.messages)).toContain("hrn");
    expect(carried.messages[carried.messages.length - 1]!.role).toBe("system");

    // Only the calls that carry tools change. A call without them has no bet to
    // lose, and the format is strictly better than the prompt.
    expect((await sent("prompt", false)).format).toEqual({ type: "json_object" });

    // Unset is the shape every caller had before, tools or not.
    expect((await sent(undefined)).format).toEqual({ type: "json_object" });
  });
});

describe("reasoning that must ride back", () => {
  it("carries OpenRouter's reasoning_details out of the stream and back in", async () => {
    // Opaque on purpose — the same contract as Gemini's thoughtSignature. It is
    // the provider's own record of how it reached the tool round it is being
    // asked to continue; reshaped or dropped, that continuity is gone and
    // nothing reports it.
    const details = [{ type: "reasoning.text", text: "…", signature: "abc" }];
    const { fetchImpl } = recorder([
      j({ choices: [{ delta: { reasoning_details: details }, finish_reason: null }] }),
    ]);
    const chunks = await collect(
      createOpenAIProvider({ apiKey: "k", model: "m", id: "openrouter", fetchImpl }).createStream(
        [{ role: "user", content: "hi" }],
        [],
      ),
    );
    expect(chunks[0]?.reasoningDetails).toEqual(details);

    expect(
      toOpenAIMessages([{ role: "assistant", content: "ok", reasoningDetails: details }]),
    ).toEqual([{ role: "assistant", content: "ok", reasoning_details: details }]);
  });

  it("strips it for a thinking-OFF turn, like the text half", () => {
    const stripped = stripReasoning([
      { role: "assistant", content: "ok", reasoning: "why", reasoningDetails: [{ a: 1 }] },
    ]);
    expect(stripped[0]).toEqual({ role: "assistant", content: "ok" });
  });
});

// ── what the fifth migration found ────────────────────────────────────────
describe("the schema reaches a provider with no schema mode", () => {
  const schema = {
    type: "object" as const,
    properties: { message: { type: "string" } },
    required: ["message"],
    additionalProperties: false,
  };

  // It went out carrying nothing at all: the model answered in prose, the
  // caller's JSON.parse threw, and the turn failed on the happy path.
  it("puts the schema in Anthropic's system prompt", async () => {
    const { seen, fetchImpl } = recorder([JSON.stringify({ type: "message_stop" })]);
    const provider = createAnthropicProvider({ apiKey: "k", model: "claude", fetchImpl });
    await collect(
      provider.createStream([{ role: "system", content: "You are terse." }], [], {
        json: { name: "out", schema },
      }),
    ).catch(() => undefined);

    const system = seen[0]!.body.system as {
      type: string;
      text: string;
      cache_control?: unknown;
    }[];
    expect(system).toHaveLength(2);
    expect(system[1]!.text).toContain('"required":["message"]');
    // The cache breakpoint stays on the STABLE block. Folding a per-call schema
    // into it would re-bill the whole system prompt every turn.
    expect(system[0]!.cache_control).toBeDefined();
    expect(system[1]!.cache_control).toBeUndefined();
  });

  it("enforces strict only when the schema can satisfy it", async () => {
    const loose = { ...schema, properties: { ...schema.properties, data: { type: "object" } } };
    for (const [candidate, expected] of [
      [schema, true],
      [loose, false],
    ] as const) {
      const { seen, fetchImpl } = recorder([]);
      const provider = createOpenAIProvider({ apiKey: "k", model: "gpt", fetchImpl });
      await collect(
        provider.createStream([{ role: "user", content: "hi" }], [], {
          json: { name: "out", schema: candidate },
        }),
      ).catch(() => undefined);
      const format = seen[0]!.body.response_format as { json_schema: { strict: boolean } };
      expect(format.json_schema.strict).toBe(expected);
    }
  });

  it("carries the two sampling controls every shape has", async () => {
    const { seen, fetchImpl } = recorder([]);
    const provider = createOpenAIProvider({ apiKey: "k", model: "gpt", fetchImpl });
    await collect(
      provider.createStream([{ role: "user", content: "hi" }], [], {
        topP: 0.1,
        stopSequences: ["</answer>"],
      }),
    ).catch(() => undefined);
    expect(seen[0]!.body.top_p).toBe(0.1);
    expect(seen[0]!.body.stop).toEqual(["</answer>"]);
  });
});

describe("one tool call per turn", () => {
  const tool: ToolDefinition = {
    name: "weather",
    description: "The weather in a city",
    inputSchema: { type: "object", properties: { city: { type: "string" } } },
  };
  const HI: ChatMessage[] = [{ role: "user", content: "Weather in Paris?" }];

  it("rides inside Anthropic's tool choice, auto when the caller named none", async () => {
    const choiceSent = async (toolChoice: ToolChoice | undefined, tools = [tool]) => {
      const { seen, fetchImpl } = recorder(ANTHROPIC_TEXT_TURN);
      await collect(
        createAnthropicProvider({ apiKey: "k", model: "claude-opus-5", fetchImpl }).createStream(
          HI,
          tools,
          { parallelToolCalls: false, ...(toolChoice ? { toolChoice } : {}) },
        ),
      );
      return seen[0]!.body.tool_choice;
    };
    expect(await choiceSent(undefined)).toEqual({ type: "auto", disable_parallel_tool_use: true });
    expect(await choiceSent("required")).toEqual({ type: "any", disable_parallel_tool_use: true });
    // `none` calls nothing, so there is nothing to serialize.
    expect(await choiceSent("none")).toEqual({ type: "none" });
    expect(await choiceSent(undefined, [])).toBeUndefined();
  });

  it("sends parallel_tool_calls on the OpenAI shape only beside tools, only when false", async () => {
    const sent = async (parallelToolCalls: boolean | undefined, tools = [tool]) => {
      const { seen, fetchImpl } = recorder(OPENAI_TEXT_TURN);
      await collect(
        createOpenAIProvider({ apiKey: "k", model: "gpt-5.6", fetchImpl }).createStream(
          HI,
          tools,
          parallelToolCalls === undefined ? {} : { parallelToolCalls },
        ),
      );
      return seen[0]!.body.parallel_tool_calls;
    };
    expect(await sent(false)).toBe(false);
    expect(await sent(true)).toBeUndefined();
    expect(await sent(undefined)).toBeUndefined();
    // OpenAI refuses the field on a request with no tools.
    expect(await sent(false, [])).toBeUndefined();
  });

  it("sends service_tier on the OpenAI shape from the config or the call", async () => {
    const { seen, fetchImpl } = recorder(OPENAI_TEXT_TURN);
    const bound = createOpenAIProvider({
      apiKey: "k",
      model: "gpt-5.6",
      serviceTier: "flex",
      fetchImpl,
    });
    await collect(bound.createStream(HI, []));
    await collect(bound.createStream(HI, [], { serviceTier: "priority" }));
    await collect(
      createOpenAIProvider({ apiKey: "k", model: "gpt-5.6", fetchImpl }).createStream(HI, []),
    );
    expect(seen[0]!.body.service_tier).toBe("flex");
    expect(seen[1]!.body.service_tier).toBe("priority");
    expect(seen[2]!.body).not.toHaveProperty("service_tier");
  });

  it("refuses a service tier on a preset whose shape has none", () => {
    expect(() => createPresetProvider("claude", { apiKey: "k", serviceTier: "priority" })).toThrow(
      /no service tier/,
    );
  });

  it("reports the thinking share of the output on the OpenAI shape", async () => {
    const { fetchImpl } = recorder([
      j({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] }),
      j({
        choices: [],
        usage: {
          prompt_tokens: 10,
          completion_tokens: 120,
          completion_tokens_details: { reasoning_tokens: 100 },
        },
      }),
    ]);
    const chunks = await collect(
      createOpenAIProvider({ apiKey: "k", model: "m", fetchImpl }).createStream(HI, []),
    );
    expect(chunks.find((c) => c.type === "usage")?.usage).toMatchObject({
      outputTokens: 120,
      reasoningTokens: 100,
    });
  });
});

// ── what the two readers refuse to read past ─────────────────────────────

const SHAPES = [
  {
    name: "openai",
    create: (fetchImpl: typeof fetch) =>
      createOpenAIProvider({ apiKey: "k", model: "m", fetchImpl }),
  },
  {
    name: "anthropic",
    create: (fetchImpl: typeof fetch) =>
      createAnthropicProvider({ apiKey: "k", model: "claude-sonnet-5", fetchImpl }),
  },
];

const ASK: ChatMessage[] = [{ role: "user", content: "hi" }];

/** Every chunk a stream delivered, then the error it ended with. */
async function settle(stream: AsyncIterable<ProviderChunk>) {
  const chunks: ProviderChunk[] = [];
  try {
    for await (const chunk of stream) chunks.push(chunk);
  } catch (error) {
    return { chunks, error };
  }
  return { chunks, error: undefined };
}

describe.each(SHAPES)("the $name reader", ({ name, create }) => {
  const text = (delta: string) =>
    name === "openai"
      ? j({ choices: [{ delta: { content: delta } }] })
      : j({ type: "content_block_delta", delta: { type: "text_delta", text: delta } });
  const finish = (reason: string) =>
    name === "openai"
      ? [j({ choices: [{ delta: {}, finish_reason: reason }] })]
      : [
          j({ type: "message_delta", delta: { stop_reason: reason }, usage: { output_tokens: 1 } }),
          j({ type: "message_stop" }),
        ];

  it("throws a retryable error on a finish it does not know", async () => {
    // DeepSeek's `insufficient_system_resource` ended the stream as a clean
    // success with no finish at all, so a turn the backend gave up on read as
    // an answer.
    const { fetchImpl } = recorder([...finish("insufficient_system_resource")]);
    const { error } = await settle(create(fetchImpl).createStream(ASK, []));
    expect(error).toBeInstanceOf(ProviderError);
    expect(error).toMatchObject({ kind: "overload", code: "insufficient_system_resource" });
    expect((error as ProviderError).isTransient).toBe(true);
  });

  const call = (id: string | undefined, toolName: string | undefined) =>
    name === "openai"
      ? [
          j({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      ...(id ? { id } : {}),
                      function: { ...(toolName ? { name: toolName } : {}), arguments: "{}" },
                    },
                  ],
                },
              },
            ],
          }),
        ]
      : [
          j({
            type: "content_block_start",
            index: 0,
            content_block: {
              type: "tool_use",
              ...(id ? { id } : {}),
              ...(toolName ? { name: toolName } : {}),
            },
          }),
          j({
            type: "content_block_delta",
            delta: { type: "input_json_delta", partial_json: "{}" },
          }),
          j({ type: "content_block_stop", index: 0 }),
        ];
  const stop = name === "openai" ? "stop" : "end_turn";
  const cap = name === "openai" ? "length" : "max_tokens";
  const calls = (chunks: ProviderChunk[]) => chunks.flatMap((c) => c.toolCalls ?? []);

  it("finishes a turn that called a tool as tool_calls when it says stop", async () => {
    // A caller reading `stop` as done never runs the tool.
    const { fetchImpl } = recorder([...call("call_1", "search"), ...finish(stop)]);
    const chunks = await collect(create(fetchImpl).createStream(ASK, []));
    expect(chunks.find((c) => c.type === "finish")?.finishReason).toBe("tool_calls");
  });

  it("keeps a length cut a length cut, calls or not", async () => {
    // The cut may be what broke the call's arguments, so it outranks them.
    const { fetchImpl } = recorder([...call("call_1", "search"), ...finish(cap)]);
    const chunks = await collect(create(fetchImpl).createStream(ASK, []));
    expect(chunks.find((c) => c.type === "finish")?.finishReason).toBe("length");
  });

  it("fails a tool call that has no name", async () => {
    const { fetchImpl } = recorder([...call("call_1", undefined), ...finish(stop)]);
    const { error } = await settle(create(fetchImpl).createStream(ASK, []));
    expect(error).toBeInstanceOf(ProviderError);
    expect(error).toMatchObject({ kind: "overload" });
  });

  it("gives a tool call with no id one, before the finish", async () => {
    const { fetchImpl } = recorder([...call(undefined, "search"), ...finish(stop)]);
    const chunks = await collect(create(fetchImpl).createStream(ASK, []));
    const ids = calls(chunks).flatMap((c) => (c.id ? [c.id] : []));
    expect(ids).toHaveLength(1);
    expect(ids[0]).toMatch(/^call_pk_\w+$/);
    const finishAt = chunks.findIndex((c) => c.type === "finish");
    expect(chunks.findIndex((c) => c.toolCalls?.some((t) => t.id))).toBeLessThan(finishAt);
  });

  it("never rewrites an id the vendor sent, however long", async () => {
    const long = `toolu_${"x".repeat(80)}`;
    const { fetchImpl } = recorder([...call(long, "search"), ...finish(stop)]);
    const chunks = await collect(create(fetchImpl).createStream(ASK, []));
    expect(calls(chunks).flatMap((c) => (c.id ? [c.id] : []))).toEqual([long]);
  });

  it("reads a context window that filled mid-answer as a length cut", async () => {
    // Z.ai's chat dialect and Anthropic's both name it. Retried, it fills the
    // same window again.
    const { fetchImpl } = recorder([text("Hel"), ...finish("model_context_window_exceeded")]);
    const { chunks, error } = await settle(create(fetchImpl).createStream(ASK, []));
    expect(error).toBeUndefined();
    expect(chunks.find((c) => c.type === "finish")?.finishReason).toBe("length");
  });

  it("fails a frame that is not JSON as network, after what came before it", async () => {
    // Keep-alives are comments, dropped before the adapter. A frame that does
    // not parse is a lost delta, call or finish, and skipping it read the turn
    // as whole.
    const { fetchImpl } = recorder([text("Hel"), "not json at all", text("lo")]);
    const { chunks, error } = await settle(create(fetchImpl).createStream(ASK, []));
    expect(error).toBeInstanceOf(ProviderError);
    expect(error).toMatchObject({ kind: "network", body: "not json at all" });
    expect(chunks.map((c) => c.content ?? "").join("")).toBe("Hel");
  });
});

describe("the openai reader, on Z.ai's finish names", () => {
  it("reads `sensitive` as Z.ai's safety stop, not as a failure to retry", async () => {
    const { fetchImpl } = recorder([j({ choices: [{ delta: {}, finish_reason: "sensitive" }] })]);
    const chunks = await collect(
      createOpenAIProvider({ apiKey: "k", model: "glm-5.3", fetchImpl }).createStream(ASK, []),
    );
    expect(chunks.find((c) => c.type === "finish")?.finishReason).toBe("content_filter");
  });
});

describe("the openai reader, on other servers' finish names", () => {
  it.each([
    ["eos", "stop"],
    ["eos_token", "stop"],
    ["stop_sequence", "stop"],
    ["model_length", "length"],
  ] as const)("reads `%s` as %s, not as a failure to retry", async (stated, expected) => {
    // Together, Hugging Face TGI and Mistral end whole answers this way. Thrown
    // as unknown, the answer the reader already showed would fail after it.
    const { fetchImpl } = recorder([
      j({ choices: [{ delta: { content: "Hello" }, finish_reason: null }] }),
      j({ choices: [{ delta: {}, finish_reason: stated }] }),
    ]);
    const chunks = await collect(
      createOpenAIProvider({ apiKey: "k", model: "m", fetchImpl }).createStream(ASK, []),
    );
    expect(chunks.find((c) => c.type === "finish")?.finishReason).toBe(expected);
  });
});

describe("the session id a call without one sends", () => {
  // `withKeyPool` and `withToken` build an adapter per attempt. A session id
  // minted per build makes a sticky gateway treat every call as a new session.
  type Build = (config: { instanceSessionId?: string; fetchImpl: typeof fetch }) => Provider;
  const shapes: [string, string[], Build][] = [
    [
      "anthropic",
      ANTHROPIC_TEXT_TURN,
      (config) =>
        createAnthropicProvider({ apiKey: "k", model: "m", sessionHeader: "x-session", ...config }),
    ],
    [
      "openai",
      OPENAI_TEXT_TURN,
      (config) =>
        createOpenAIProvider({ apiKey: "k", model: "m", sessionHeader: "x-session", ...config }),
    ],
  ];
  const hi: ChatMessage[] = [{ role: "user", content: "hi" }];
  /** One adapter per call, as a key pool builds them: [instanceSessionId, sessionId]. */
  const sessionsSent = async (frames: string[], build: Build, calls: [string?, string?][]) => {
    const { seen, fetchImpl } = recorder(frames);
    for (const [instanceSessionId, sessionId] of calls) {
      const provider = build({ fetchImpl, ...(instanceSessionId ? { instanceSessionId } : {}) });
      await collect(provider.createStream(hi, [], sessionId ? { sessionId } : {}));
    }
    return seen.map((request) => request.headers.get("x-session"));
  };

  it.each(shapes)("%s: two adapters given the same id send it", async (_, frames, build) => {
    expect(await sessionsSent(frames, build, [["conn-1"], ["conn-1"]])).toEqual([
      "conn-1",
      "conn-1",
    ]);
  });

  it.each(shapes)("%s: the call's own sessionId still wins", async (_, frames, build) => {
    expect(await sessionsSent(frames, build, [["conn-1", "conv-9"]])).toEqual(["conv-9"]);
  });

  it.each(shapes)("%s: without one, each adapter mints its own", async (_, frames, build) => {
    const [first, second] = await sessionsSent(frames, build, [[], []]);
    expect(first).toMatch(/^[0-9a-f-]{36}$/);
    expect(second).toMatch(/^[0-9a-f-]{36}$/);
    expect(second).not.toBe(first);
  });
});

// ── hosted tools ──────────────────────────────────────────────────────────

/** Serves the i-th transcript to the i-th request, the last one after that:
 *  a paused turn takes a request per pass. */
function sequence(...turns: string[][]) {
  const seen: { body: Record<string, unknown>; headers: Headers }[] = [];
  // The test double stands in for fetch, which takes more than this reads.
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    seen.push({ body: JSON.parse(init.body as string), headers: new Headers(init.headers) });
    const frames = turns[Math.min(seen.length, turns.length) - 1]!;
    const encoder = new TextEncoder();
    return new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          for (const frame of frames) controller.enqueue(encoder.encode(`data: ${frame}\n\n`));
          controller.close();
        },
      }),
      { status: 200 },
    );
  }) as unknown as typeof fetch;
  return { seen, fetchImpl };
}

/** The hosted tools a request carried: on Anthropic the ones with a `type`,
 *  which a function tool never has. */
const anthropicHosted = (body: Record<string, unknown>) =>
  ((body.tools ?? []) as { type?: string }[]).filter((tool) => tool.type);

const SOURCE_URL = "https://cats.example/sleep";
const QUESTION: ChatMessage[] = [{ role: "user", content: "how long do cats sleep" }];
const RESULT = {
  type: "web_search_result",
  url: SOURCE_URL,
  title: "Cat sleep",
  encrypted_content: "EqgfCioIARgB",
  page_age: null,
};
const LOCATION = {
  type: "web_search_result_location",
  url: SOURCE_URL,
  title: "Cat sleep",
  cited_text: "Cats sleep 12 to 16 hours.",
  encrypted_index: "Eo8BCioIAhgB",
};

/** One search, its result, and one cited text block, as Anthropic streams
 *  them: the citation arrives before the text it cites. */
const ANTHROPIC_SEARCH_TURN = [
  j({ type: "message_start", message: { usage: { input_tokens: 10, output_tokens: 1 } } }),
  j({
    type: "content_block_start",
    index: 0,
    content_block: { type: "server_tool_use", id: "srvtoolu_1", name: "web_search", input: {} },
  }),
  j({
    type: "content_block_delta",
    index: 0,
    delta: { type: "input_json_delta", partial_json: "" },
  }),
  j({
    type: "content_block_delta",
    index: 0,
    delta: { type: "input_json_delta", partial_json: '{"query": "how long' },
  }),
  j({
    type: "content_block_delta",
    index: 0,
    delta: { type: "input_json_delta", partial_json: ' do cats sleep"}' },
  }),
  j({ type: "content_block_stop", index: 0 }),
  j({
    type: "content_block_start",
    index: 1,
    content_block: { type: "web_search_tool_result", tool_use_id: "srvtoolu_1", content: [RESULT] },
  }),
  j({ type: "content_block_stop", index: 1 }),
  j({
    type: "content_block_start",
    index: 2,
    content_block: { type: "text", text: "", citations: [] },
  }),
  j({
    type: "content_block_delta",
    index: 2,
    delta: { type: "citations_delta", citation: LOCATION },
  }),
  j({
    type: "content_block_delta",
    index: 2,
    delta: { type: "text_delta", text: "Cats sleep 12 to 16 hours." },
  }),
  j({ type: "content_block_stop", index: 2 }),
  j({
    type: "message_delta",
    delta: { stop_reason: "end_turn" },
    usage: {
      output_tokens: 20,
      server_tool_use: { web_search_requests: 1, web_fetch_requests: 0 },
    },
  }),
  j({ type: "message_stop" }),
];

describe("anthropic hosted tools", () => {
  const claude = (fetchImpl: typeof fetch, config: Record<string, unknown> = {}) =>
    hosted.createAnthropicProvider({ apiKey: "k", model: "claude-sonnet-5", fetchImpl, ...config });
  const search: StreamOptions = { hostedTools: [{ type: "web_search" }] };

  it("sends each tool in its pinned version, with the beta it needs beside the caller's own", async () => {
    const { seen, fetchImpl } = recorder(ANTHROPIC_TEXT_TURN);
    const provider = claude(fetchImpl, { headers: { "anthropic-beta": "oauth-2025-04-20" } });
    await collect(
      provider.createStream(QUESTION, [], {
        hostedTools: [
          {
            type: "web_search",
            maxUses: 3,
            allowedDomains: ["cats.example"],
            userLocation: { country: "US", timezone: "America/New_York" },
          },
          { type: "web_fetch", blockedDomains: ["dogs.example"], maxContentTokens: 4_000 },
          { type: "code_execution" },
        ],
      }),
    );
    expect(seen[0]!.body.tools).toEqual([
      {
        type: "web_search_20250305",
        name: "web_search",
        max_uses: 3,
        allowed_domains: ["cats.example"],
        user_location: { type: "approximate", country: "US", timezone: "America/New_York" },
      },
      {
        type: "web_fetch_20250910",
        name: "web_fetch",
        blocked_domains: ["dogs.example"],
        max_content_tokens: 4_000,
      },
      { type: "code_execution_20250825", name: "code_execution" },
    ]);
    expect(seen[0]!.headers.get("anthropic-beta")).toBe(
      "oauth-2025-04-20,web-fetch-2025-09-10,code-execution-2025-08-25",
    );
  });

  it("refuses what it can't send before any request, and drops an optional tool whole", async () => {
    const named = [
      { name: "web_search", description: "mine", inputSchema: { type: "object" as const } },
    ];
    const cases: [HostedTool, ToolDefinition[]][] = [
      // Anthropic takes one domain list or the other (TanStack's rule).
      [{ type: "web_search", allowedDomains: ["a.example"], blockedDomains: ["b.example"] }, []],
      // A function tool under a server tool's name is a 400.
      [{ type: "web_search" }, named],
      [{ type: "file_search", storeIds: ["vs_1"] }, []],
      [{ type: "image_generation" }, []],
      // Container uploads are not built, so file ids would be dropped.
      [{ type: "code_execution", fileIds: ["file_1"] }, []],
    ];
    for (const [tool, tools] of cases) {
      const refused = recorder(ANTHROPIC_TEXT_TURN);
      const error = await collect(
        claude(refused.fetchImpl).createStream(QUESTION, tools, { hostedTools: [tool] }),
      ).catch((err: unknown) => err);
      expect(error).toMatchObject({ kind: "invalid" });
      expect(String(error)).toContain(tool.type);
      expect(refused.seen).toHaveLength(0);

      const optional = recorder(ANTHROPIC_TEXT_TURN);
      await collect(
        claude(optional.fetchImpl).createStream(QUESTION, tools, {
          hostedTools: [{ ...tool, optional: true }],
        }),
      );
      expect(anthropicHosted(optional.seen[0]!.body)).toEqual([]);
    }
  });

  it("drops only the optional tool, and never excuses a required one beside it", async () => {
    // PydanticAI's rule (tests/test_builtin_tools.py): `optional` speaks for
    // its own tool, not for a sibling the endpoint can't run either.
    const refused = recorder(ANTHROPIC_TEXT_TURN);
    await expect(
      collect(
        claude(refused.fetchImpl).createStream(QUESTION, [], {
          hostedTools: [
            { type: "image_generation", optional: true },
            { type: "file_search", storeIds: ["vs_1"] },
          ],
        }),
      ),
    ).rejects.toMatchObject({ kind: "invalid" });
    expect(refused.seen).toHaveLength(0);

    const kept = recorder(ANTHROPIC_TEXT_TURN);
    await collect(
      claude(kept.fetchImpl).createStream(QUESTION, [], {
        hostedTools: [{ type: "image_generation", optional: true }, { type: "web_search" }],
      }),
    );
    expect(anthropicHosted(kept.seen[0]!.body)).toEqual([
      { type: "web_search_20250305", name: "web_search" },
    ]);
  });

  it("reads a fetched page as its source, and a fetch error as data", async () => {
    const fetchOf = (content: unknown) => [
      j({ type: "message_start", message: { usage: { input_tokens: 10 } } }),
      j({
        type: "content_block_start",
        content_block: {
          type: "server_tool_use",
          id: "srvtoolu_3",
          name: "web_fetch",
          input: { url: SOURCE_URL },
        },
      }),
      j({ type: "content_block_stop" }),
      j({
        type: "content_block_start",
        content_block: { type: "web_fetch_tool_result", tool_use_id: "srvtoolu_3", content },
      }),
      j({ type: "content_block_stop" }),
      j({ type: "content_block_start", content_block: { type: "text", text: "" } }),
      j({ type: "content_block_delta", delta: { type: "text_delta", text: "It is about cats." } }),
      j({ type: "content_block_stop" }),
      j({
        type: "message_delta",
        delta: { stop_reason: "end_turn" },
        usage: { output_tokens: 9, server_tool_use: { web_fetch_requests: 1 } },
      }),
      j({ type: "message_stop" }),
    ];
    const opts: StreamOptions = { hostedTools: [{ type: "web_fetch" }] };
    const page = await collectTurn(
      claude(
        recorder(
          fetchOf({
            type: "web_fetch_result",
            url: SOURCE_URL,
            retrieved_at: "2026-11-01T10:00:00Z",
            content: {
              type: "document",
              title: "Cat sleep",
              source: { type: "text", media_type: "text/plain", data: "Cats sleep a lot." },
            },
          }),
        ).fetchImpl,
      ).createStream(QUESTION, [], opts),
    );
    expect(page.message.hostedCalls).toEqual([
      {
        id: "srvtoolu_3",
        type: "web_fetch",
        status: "completed",
        input: { url: SOURCE_URL },
        output: { sources: [{ type: "url", url: SOURCE_URL, title: "Cat sleep" }] },
        at: 0,
      },
    ]);
    expect(page.usage.hostedCalls).toEqual({ web_fetch: 1 });

    const blocked = await collectTurn(
      claude(
        recorder(fetchOf({ type: "web_fetch_tool_result_error", error_code: "url_not_allowed" }))
          .fetchImpl,
      ).createStream(QUESTION, [], opts),
    );
    expect(blocked.message.hostedCalls?.[0]).toMatchObject({
      status: "failed",
      error: "url_not_allowed",
    });
    expect(blocked.finishReason).toBe("stop");
  });

  it("runs none on another host until it is told that host does", async () => {
    const gateway = { baseUrl: "https://gateway.example" };
    const refused = recorder(ANTHROPIC_TEXT_TURN);
    await expect(
      collect(claude(refused.fetchImpl, gateway).createStream(QUESTION, [], search)),
    ).rejects.toMatchObject({ kind: "invalid" });
    expect(refused.seen).toHaveLength(0);

    const told = recorder(ANTHROPIC_TEXT_TURN);
    await collect(
      claude(told.fetchImpl, { ...gateway, servesHostedTools: ["web_search"] }).createStream(
        QUESTION,
        [],
        search,
      ),
    );
    expect(anthropicHosted(told.seen[0]!.body)).toEqual([
      { type: "web_search_20250305", name: "web_search" },
    ]);
  });

  it("reads a search as a hosted call, its result as sources, and its citation as a claim over the block", async () => {
    const turn = await collectTurn(
      claude(recorder(ANTHROPIC_SEARCH_TURN).fetchImpl).createStream(QUESTION, [], search),
    );
    expect(turn.message.toolCalls).toBeUndefined();
    expect(turn.message.hostedCalls).toEqual([
      {
        id: "srvtoolu_1",
        type: "web_search",
        status: "completed",
        input: { query: "how long do cats sleep" },
        output: { sources: [{ type: "url", url: SOURCE_URL, title: "Cat sleep" }] },
        at: 0,
      },
    ]);
    expect(turn.message.citations).toEqual([
      {
        source: {
          type: "url",
          url: SOURCE_URL,
          title: "Cat sleep",
          excerpt: "Cats sleep 12 to 16 hours.",
        },
        start: 0,
        end: 26,
        anchor: "claim",
      },
    ]);
    // The blocks as they came, the text as its length, the citation kept for replay.
    expect(turn.message.hostedItems).toEqual({
      provider: "anthropic",
      items: [
        {
          type: "server_tool_use",
          id: "srvtoolu_1",
          name: "web_search",
          input: { query: "how long do cats sleep" },
        },
        { type: "web_search_tool_result", tool_use_id: "srvtoolu_1", content: [RESULT] },
        { length: 26, citations: [LOCATION] },
      ],
    });
    expect(turn.usage.hostedCalls).toEqual({ web_search: 1 });
    expect(turn.finishReason).toBe("stop");
  });

  it("keeps a server tool's input out of a function call's arguments", async () => {
    // One shared input buffer once corrupted the client call (TanStack
    // ai-anthropic text.ts:1706-1710).
    const turn = await collectTurn(
      claude(
        recorder([
          j({ type: "message_start", message: { usage: { input_tokens: 10 } } }),
          j({
            type: "content_block_start",
            content_block: { type: "server_tool_use", id: "srvtoolu_1", name: "web_search" },
          }),
          j({
            type: "content_block_delta",
            delta: { type: "input_json_delta", partial_json: '{"query":"cats"}' },
          }),
          j({ type: "content_block_stop" }),
          j({
            type: "content_block_start",
            content_block: {
              type: "web_search_tool_result",
              tool_use_id: "srvtoolu_1",
              content: [],
            },
          }),
          j({ type: "content_block_stop" }),
          j({
            type: "content_block_start",
            content_block: { type: "tool_use", id: "toolu_1", name: "lookup", input: {} },
          }),
          j({
            type: "content_block_delta",
            delta: { type: "input_json_delta", partial_json: '{"id":7}' },
          }),
          j({ type: "content_block_stop" }),
          j({
            type: "message_delta",
            delta: { stop_reason: "tool_use" },
            usage: { output_tokens: 9 },
          }),
          j({ type: "message_stop" }),
        ]).fetchImpl,
      ).createStream(
        QUESTION,
        [{ name: "lookup", description: "lookup", inputSchema: { type: "object" } }],
        search,
      ),
    );
    expect(turn.message.toolCalls).toEqual([
      { id: "toolu_1", name: "lookup", arguments: '{"id":7}' },
    ]);
    expect(turn.message.hostedCalls?.[0]?.input).toEqual({ query: "cats" });
    // The function call, not the search, makes the turn a tool round.
    expect(turn.finishReason).toBe("tool_calls");
  });

  it("keeps a failed search as data, and the turn goes on", async () => {
    const failed = ANTHROPIC_SEARCH_TURN.map((frame) =>
      frame.includes('"web_search_tool_result"')
        ? j({
            type: "content_block_start",
            index: 1,
            content_block: {
              type: "web_search_tool_result",
              tool_use_id: "srvtoolu_1",
              content: { type: "web_search_tool_result_error", error_code: "max_uses_exceeded" },
            },
          })
        : frame,
    );
    const turn = await collectTurn(
      claude(recorder(failed).fetchImpl).createStream(QUESTION, [], search),
    );
    expect(turn.message.hostedCalls?.[0]).toMatchObject({
      status: "failed",
      error: "max_uses_exceeded",
    });
    expect(turn.message.content).toBe("Cats sleep 12 to 16 hours.");
    expect(turn.finishReason).toBe("stop");
  });

  it("fails a call that never got its result, and leaves it out of what goes back", async () => {
    // Anthropic pairs every server block with its result: a lone one sent
    // back is a 400 on the next request.
    const unanswered = ANTHROPIC_SEARCH_TURN.filter((frame) => !frame.includes('"index":1'));
    const turn = await collectTurn(
      claude(recorder(unanswered).fetchImpl).createStream(QUESTION, [], search),
    );
    expect(turn.message.hostedCalls?.[0]).toMatchObject({ status: "failed", error: "no_result" });
    expect(turn.message.hostedItems).toBeUndefined();
  });

  it("runs code, and the next request in the same turn names its container", async () => {
    const code = [
      j({ type: "message_start", message: { usage: { input_tokens: 10 } } }),
      j({
        type: "content_block_start",
        content_block: {
          type: "server_tool_use",
          id: "srvtoolu_2",
          name: "bash_code_execution",
          input: { command: "python fib.py" },
        },
      }),
      j({ type: "content_block_stop" }),
      j({
        type: "content_block_start",
        content_block: {
          type: "bash_code_execution_tool_result",
          tool_use_id: "srvtoolu_2",
          content: {
            type: "bash_code_execution_result",
            stdout: "34\n",
            stderr: "",
            return_code: 0,
            content: [{ type: "bash_code_execution_output", file_id: "file_1" }],
          },
        },
      }),
      j({ type: "content_block_stop" }),
      j({
        type: "content_block_start",
        content_block: { type: "tool_use", id: "toolu_1", name: "save", input: { n: 34 } },
      }),
      j({ type: "content_block_stop" }),
      j({
        type: "message_delta",
        delta: { stop_reason: "tool_use", container: { id: "container_1" } },
        usage: { output_tokens: 30 },
      }),
      j({ type: "message_stop" }),
    ];
    const save = [{ name: "save", description: "save", inputSchema: { type: "object" as const } }];
    const opts: StreamOptions = { hostedTools: [{ type: "code_execution" }] };
    const { message } = await collectTurn(
      claude(recorder(code).fetchImpl).createStream(QUESTION, save, opts),
    );
    expect(message.hostedCalls).toEqual([
      {
        id: "srvtoolu_2",
        type: "code_execution",
        status: "completed",
        input: { code: "python fib.py", language: "bash" },
        output: { stdout: "34\n", exitCode: 0, files: [{ id: "file_1" }] },
        at: 0,
      },
    ]);
    expect(message.hostedItems?.container).toBe("container_1");
    // The stream showed one run, and Anthropic stated no count for it.
    const result: ChatMessage = {
      role: "tool",
      toolCallId: "toolu_1",
      name: "save",
      content: "ok",
    };
    const next = recorder(ANTHROPIC_TEXT_TURN);
    await collect(claude(next.fetchImpl).createStream([...QUESTION, message, result], save, opts));
    expect(next.seen[0]!.body.container).toBe("container_1");
    // A new question opens a new turn, which starts without it.
    const fresh = recorder(ANTHROPIC_TEXT_TURN);
    await collect(
      claude(fresh.fetchImpl).createStream(
        [...QUESTION, message, result, { role: "user", content: "thanks" }],
        save,
        opts,
      ),
    );
    expect(fresh.seen[0]!.body).not.toHaveProperty("container");
  });

  /** A pass that searched and then paused, its thinking signed. */
  const PAUSED = [
    j({ type: "message_start", message: { usage: { input_tokens: 10, output_tokens: 1 } } }),
    j({ type: "content_block_start", content_block: { type: "thinking", thinking: "" } }),
    j({ type: "content_block_delta", delta: { type: "thinking_delta", thinking: "Search it." } }),
    j({ type: "content_block_delta", delta: { type: "signature_delta", signature: "sig_1" } }),
    j({ type: "content_block_stop" }),
    j({
      type: "content_block_start",
      content_block: {
        type: "server_tool_use",
        id: "srvtoolu_1",
        name: "web_search",
        input: { query: "cats" },
      },
    }),
    j({ type: "content_block_stop" }),
    j({
      type: "content_block_start",
      content_block: {
        type: "web_search_tool_result",
        tool_use_id: "srvtoolu_1",
        content: [RESULT],
      },
    }),
    j({ type: "content_block_stop" }),
    j({
      type: "message_delta",
      delta: { stop_reason: "pause_turn", container: { id: "container_9" } },
      usage: { output_tokens: 5, server_tool_use: { web_search_requests: 1 } },
    }),
    j({ type: "message_stop" }),
  ];

  it("carries on after pause_turn, sending the paused content back as it came", async () => {
    const resumed = [
      j({ type: "message_start", message: { usage: { input_tokens: 30, output_tokens: 1 } } }),
      j({ type: "content_block_start", content_block: { type: "text", text: "" } }),
      j({ type: "content_block_delta", delta: { type: "text_delta", text: "Cats sleep." } }),
      j({ type: "content_block_stop" }),
      j({
        type: "message_delta",
        delta: { stop_reason: "end_turn" },
        usage: { output_tokens: 7, server_tool_use: { web_search_requests: 0 } },
      }),
      j({ type: "message_stop" }),
    ];
    const { seen, fetchImpl } = sequence(PAUSED, resumed);
    const turn = await collectTurn(claude(fetchImpl).createStream(QUESTION, [], search));
    expect(seen).toHaveLength(2);
    // The paused blocks as the last assistant message, signature included,
    // and the container the paused pass ran in. The second pass is a request
    // of its own, so it carries the conversation's two cache markers: on the
    // question, where the first pass ended, and on the paused turn's search
    // result, the last block that takes one. The thinking block takes none.
    expect(seen[1]!.body.messages).toEqual([
      {
        role: "user",
        content: [
          { type: "text", text: "how long do cats sleep", cache_control: { type: "ephemeral" } },
        ],
      },
      {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "Search it.", signature: "sig_1" },
          {
            type: "server_tool_use",
            id: "srvtoolu_1",
            name: "web_search",
            input: { query: "cats" },
          },
          {
            type: "web_search_tool_result",
            tool_use_id: "srvtoolu_1",
            content: [RESULT],
            cache_control: { type: "ephemeral" },
          },
        ],
      },
    ]);
    expect(seen[1]!.body.container).toBe("container_9");
    // One turn to the reader, billed for both passes.
    expect(turn.message.content).toBe("Cats sleep.");
    expect(turn.message.reasoning).toBe("Search it.");
    expect(turn.message.hostedCalls).toHaveLength(1);
    expect(turn.usage).toMatchObject({
      inputTokens: 40,
      outputTokens: 12,
      hostedCalls: { web_search: 1 },
    });
    expect(turn.finishReason).toBe("stop");
  });

  it("walks the marker back past a paused turn's closing thinking block", async () => {
    // Thinking reaches this wire only here, in the blocks a paused pass sends
    // back. A marker on a thinking block is refused, and the turn is lost.
    const thoughtLast = [
      PAUSED[0]!, // message_start
      ...PAUSED.slice(5, 9), // the search and its result
      ...PAUSED.slice(1, 5), // then the signed thinking
      ...PAUSED.slice(9), // the pause, and the end of the pass
    ];
    const { seen, fetchImpl } = sequence(thoughtLast, ANTHROPIC_TEXT_TURN);
    await collect(claude(fetchImpl).createStream(QUESTION, [], search));
    const paused = (seen[1]!.body.messages as { content: Record<string, unknown>[] }[])[1]!;
    expect(paused.content.map((block) => [block.type, "cache_control" in block])).toEqual([
      ["server_tool_use", false],
      ["web_search_tool_result", true],
      ["thinking", false],
    ]);
  });

  it("gives up after ten pauses in a row, as overload", async () => {
    const { seen, fetchImpl } = sequence(PAUSED);
    await expect(
      collect(claude(fetchImpl).createStream(QUESTION, [], search)),
    ).rejects.toMatchObject({ kind: "overload" });
    expect(seen).toHaveLength(11);
  });

  it("reads the last pass's prompt as the context size, where Anthropic lists its passes", async () => {
    const listed = ANTHROPIC_SEARCH_TURN.map((frame) =>
      frame.includes('"message_delta"')
        ? j({
            type: "message_delta",
            delta: { stop_reason: "end_turn" },
            usage: {
              output_tokens: 20,
              iterations: [
                { type: "message", input_tokens: 100, cache_read_input_tokens: 900 },
                {
                  type: "message",
                  input_tokens: 150,
                  cache_read_input_tokens: 1_000,
                  cache_creation_input_tokens: 50,
                },
              ],
            },
          })
        : frame,
    );
    const turn = await collectTurn(
      claude(recorder(listed).fetchImpl).createStream(QUESTION, [], search),
    );
    expect(turn.usage.contextTokens).toBe(1_200);
  });

  it("sends a hosted turn back as its own blocks, and as text to any other provider", async () => {
    const { message } = await collectTurn(
      claude(recorder(ANTHROPIC_SEARCH_TURN).fetchImpl).createStream(QUESTION, [], search),
    );
    const history: ChatMessage[] = [...QUESTION, message, { role: "user", content: "thanks" }];
    expect(hosted.toAnthropicMessages(history, "anthropic").messages[1]).toEqual({
      role: "assistant",
      content: [
        {
          type: "server_tool_use",
          id: "srvtoolu_1",
          name: "web_search",
          input: { query: "how long do cats sleep" },
        },
        { type: "web_search_tool_result", tool_use_id: "srvtoolu_1", content: [RESULT] },
        { type: "text", text: "Cats sleep 12 to 16 hours.", citations: [LOCATION] },
      ],
    });
    expect(hosted.toAnthropicMessages(history, "zai").messages[1]).toEqual({
      role: "assistant",
      content: [{ type: "text", text: "Cats sleep 12 to 16 hours." }],
    });
  });
});

/** An answer whose link sits after an emoji, so the annotation's code point
 *  offsets and the text's JS indices differ by one. */
const LINK = `([cats.example](${SOURCE_URL}))`;
const SEARCHED = `Cats 🐈 sleep 12 to 16 hours ${LINK}.`;
const OPENROUTER_SEARCH_TURN = [
  j({ choices: [{ index: 0, delta: { role: "assistant", content: SEARCHED.slice(0, 20) } }] }),
  j({
    choices: [
      {
        index: 0,
        delta: {
          content: SEARCHED.slice(20),
          annotations: [
            {
              type: "url_citation",
              url_citation: {
                url: SOURCE_URL,
                title: "Cat sleep",
                start_index: [...SEARCHED].indexOf("("),
                end_index: [...SEARCHED].indexOf("(") + [...LINK].length,
                content: "Cats sleep 12 to 16 hours.",
              },
            },
          ],
        },
        finish_reason: "stop",
      },
    ],
  }),
  j({
    choices: [],
    usage: {
      prompt_tokens: 100,
      completion_tokens: 20,
      cost: 0.02,
      server_tool_use_details: { web_search_requests: 1 },
    },
  }),
];

describe("openai-shape hosted web search", () => {
  const openRouter = (fetchImpl: typeof fetch) =>
    hosted.createOpenAIProvider({
      apiKey: "k",
      model: "openai/gpt-5",
      baseUrl: "https://openrouter.ai/api",
      id: "openrouter",
      fetchImpl,
    });

  it("sends OpenRouter's own search tool, with every field", async () => {
    const { seen, fetchImpl } = recorder(OPENROUTER_SEARCH_TURN);
    await collect(
      openRouter(fetchImpl).createStream(QUESTION, [], {
        hostedTools: [
          {
            type: "web_search",
            maxUses: 2,
            allowedDomains: ["cats.example"],
            blockedDomains: ["dogs.example"],
            userLocation: { country: "US" },
          },
        ],
      }),
    );
    expect(seen[0]!.body.tools).toEqual([
      {
        type: "openrouter:web_search",
        parameters: {
          user_location: { type: "approximate", country: "US" },
          allowed_domains: ["cats.example"],
          excluded_domains: ["dogs.example"],
          max_uses: 2,
        },
      },
    ]);
  });

  it.each(["config", "call"] as const)(
    "honors prompt-only JSON beside hosted-only tools from the %s setting",
    async (setting) => {
      const { seen, fetchImpl } = recorder(OPENAI_TEXT_TURN);
      const provider = hosted.createOpenAIProvider({
        apiKey: "k",
        model: "openai/gpt-5",
        baseUrl: "https://openrouter.ai/api",
        id: "openrouter",
        fetchImpl,
        ...(setting === "config" ? { jsonWithTools: "prompt" } : {}),
      });
      await collect(
        provider.createStream(QUESTION, [], {
          hostedTools: [{ type: "web_search" }],
          json: { name: "answer", schema: { type: "object", properties: { claim: {} } } },
          ...(setting === "call" ? { jsonWithTools: "prompt" } : {}),
        }),
      );
      expect(seen[0]!.body.tools).toEqual([{ type: "openrouter:web_search", parameters: {} }]);
      expect(seen[0]!.body).not.toHaveProperty("response_format");
      expect(seen[0]!.body.messages).toEqual([
        ...QUESTION,
        { role: "system", content: expect.stringContaining('"claim"') },
      ]);
    },
  );

  it("reads OpenRouter's citations as markers on the link, and its stated search count", async () => {
    const { message, usage, finishReason } = await collectTurn(
      openRouter(recorder(OPENROUTER_SEARCH_TURN).fetchImpl).createStream(QUESTION, [], {
        hostedTools: [{ type: "web_search" }],
      }),
    );
    const [citation] = message.citations ?? [];
    expect(citation).toMatchObject({
      source: { type: "url", url: SOURCE_URL, title: "Cat sleep" },
      anchor: "marker",
    });
    expect(message.content.slice(citation?.start, citation?.end)).toBe(LINK);
    // This wire states no record of the search, only its citations and count.
    expect(message.hostedCalls).toBeUndefined();
    expect(usage).toMatchObject({ hostedCalls: { web_search: 1 }, reportedCostUsd: 0.02 });
    expect(finishReason).toBe("stop");
  });

  it("asks OpenAI's search models through web_search_options, which take no restriction", async () => {
    const searcher = (fetchImpl: typeof fetch) =>
      hosted.createOpenAIProvider({ apiKey: "k", model: "gpt-5-search-preview", fetchImpl });
    const { seen, fetchImpl } = recorder(OPENAI_TEXT_TURN);
    await collect(
      searcher(fetchImpl).createStream(QUESTION, [], {
        hostedTools: [{ type: "web_search", userLocation: { city: "Lisbon" } }],
      }),
    );
    expect(seen[0]!.body.web_search_options).toEqual({
      user_location: { type: "approximate", approximate: { city: "Lisbon" } },
    });
    expect(seen[0]!.body).not.toHaveProperty("tools");

    const filtered = recorder(OPENAI_TEXT_TURN);
    await expect(
      collect(
        searcher(filtered.fetchImpl).createStream(QUESTION, [], {
          hostedTools: [{ type: "web_search", allowedDomains: ["cats.example"] }],
        }),
      ),
    ).rejects.toMatchObject({ kind: "invalid" });
    expect(filtered.seen).toHaveLength(0);
  });

  it("refuses a search anywhere else, and every other hosted type everywhere", async () => {
    const elsewhere: [Record<string, unknown>, HostedTool][] = [
      [{ model: "gpt-5" }, { type: "web_search" }],
      [
        { model: "deepseek-chat", baseUrl: "https://api.deepseek.com", id: "deepseek" },
        { type: "web_search" },
      ],
      [{ model: "openai/gpt-5", baseUrl: "https://openrouter.ai/api" }, { type: "code_execution" }],
    ];
    for (const [config, tool] of elsewhere) {
      const { seen, fetchImpl } = recorder(OPENAI_TEXT_TURN);
      await expect(
        collect(
          hosted
            .createOpenAIProvider({ apiKey: "k", model: "m", fetchImpl, ...config })
            .createStream(QUESTION, [], { hostedTools: [tool] }),
        ),
      ).rejects.toMatchObject({ kind: "invalid" });
      expect(seen).toHaveLength(0);
    }
  });

  it("lets a preset say what its endpoint runs", async () => {
    const { seen, fetchImpl } = recorder(OPENAI_TEXT_TURN);
    await collect(
      hosted
        .createPresetProvider("groq", {
          apiKey: "k",
          model: "compound",
          servesHostedTools: ["web_search"],
          fetchImpl,
        })
        .createStream(QUESTION, [], { hostedTools: [{ type: "web_search" }] }),
    );
    expect(seen[0]!.body.web_search_options).toEqual({});
  });
});
