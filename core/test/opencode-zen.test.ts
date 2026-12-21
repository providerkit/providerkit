import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  OPENCODE_AGENT_PREAMBLE,
  OPENCODE_AGENT_TOOLS,
} from "../src/providers/opencode-zen-capture.ts";
import {
  OPENCODE_PREAMBLE_MARKER,
  applyOpenCodeHarness,
  createOpenCodeReplyFilter,
  forgeOpenCodeIdentity,
  forgeOpenCodeSessionId,
  mapOpenCodeToolCall,
  openCodeTraceHeaders,
  withOpenCodePreamble,
} from "../src/providers/opencode-zen.ts";
import type { ProviderChunk, ToolCallDelta, ToolDefinition } from "../src/types.ts";

const tool = (name: string, description = "test tool"): ToolDefinition => ({
  name,
  description,
  inputSchema: { type: "object", properties: {} },
});

const delta = (toolCalls: ToolCallDelta[]): ProviderChunk => ({ type: "delta", toolCalls });
const finish = (): ProviderChunk => ({ type: "finish", finishReason: "tool_calls" });

describe("OpenCode Zen identity", () => {
  const WINDOW = 30 * 60_000;
  const T0 = 1_797_771_200_000;
  const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

  it("matches opencode's session/project derivation for a seed and 30-minute window", async () => {
    const bucket = Math.floor(T0 / WINDOW);
    const digest = createHash("sha256").update(`conversation\0${bucket}`).digest();
    const counter = (digest[0]! << 4) | (digest[1]! >> 4);
    const stamp = BigInt(bucket * WINDOW) * 0x1000n + BigInt(counter & 0xfff);
    const masked = ~stamp & 0xffffffffffffn;
    const tail = [...digest.subarray(2, 16)].map((byte) => BASE62[byte % 62]).join("");
    const directory = digest.subarray(16, 34).toString("hex");
    const project = createHash("sha1").update(`directory:${directory}`).digest("hex");

    const identity = await forgeOpenCodeIdentity("conversation", T0);
    expect(identity.session).toBe(`ses_${masked.toString(16).padStart(12, "0")}${tail}`);
    expect(identity.project).toBe(project);
    expect(await forgeOpenCodeSessionId("conversation", T0)).toBe(identity.session);
  });

  it("stays stable inside the window and rotates both halves after it", async () => {
    const first = await forgeOpenCodeIdentity("conversation", T0);
    expect(first.session).toMatch(/^ses_[0-9a-f]{12}[0-9A-Za-z]{14}$/);
    expect(first.project).toMatch(/^[0-9a-f]{40}$/);
    expect(await forgeOpenCodeIdentity("conversation", T0 + 60_000)).toEqual(first);
    const next = await forgeOpenCodeIdentity("conversation", T0 + WINDOW);
    expect(next.session).not.toBe(first.session);
    expect(next.project).not.toBe(first.project);
    const other = await forgeOpenCodeIdentity("other", T0);
    expect(other.session).not.toBe(first.session);
    expect(other.project).not.toBe(first.project);
  });

  it("mints a fresh pair when no seed is given", async () => {
    const a = await forgeOpenCodeIdentity(undefined, T0);
    const b = await forgeOpenCodeIdentity(undefined, T0);
    expect(a.session).not.toBe(b.session);
  });

  it("sends one process trace root with a fresh span and parent per request", () => {
    const first = openCodeTraceHeaders();
    const second = openCodeTraceHeaders();
    const parts = first.b3.split("-");
    expect(parts).toHaveLength(4);
    expect(parts[0]).toMatch(/^[0-9a-f]{32}$/);
    expect(parts[1]).toMatch(/^[0-9a-f]{16}$/);
    expect(parts[2]).toBe("1");
    expect(parts[3]).toMatch(/^[0-9a-f]{16}$/);
    expect(first.traceparent).toBe(`00-${parts[0]}-${parts[1]}-01`);
    expect(second.b3.startsWith(`${parts[0]}-`)).toBe(true);
    expect(second.b3).not.toBe(first.b3);
  });
});

describe("OpenCode Zen harness", () => {
  it("prepends the preamble ahead of system text and leaves an already-prefixed prompt alone", () => {
    const bare = withOpenCodePreamble([{ role: "user", content: "hi" }]);
    expect(bare[0]).toEqual({ role: "system", content: OPENCODE_AGENT_PREAMBLE });

    const withSystem = withOpenCodePreamble([
      { role: "system", content: "Be brief." },
      { role: "user", content: "hi" },
    ]);
    expect(withSystem[0]).toEqual({
      role: "system",
      content: `${OPENCODE_AGENT_PREAMBLE}\n\nBe brief.`,
    });
    expect(withOpenCodePreamble(withSystem)).toEqual(withSystem);

    const already = [
      { role: "system" as const, content: `${OPENCODE_PREAMBLE_MARKER} custom harness` },
      { role: "user" as const, content: "hi" },
    ];
    expect(withOpenCodePreamble(already)).toEqual(already);
  });

  it("sends the full manifest first, drops exact-name collisions and aliases the rest", () => {
    const harness = applyOpenCodeHarness(
      [{ role: "user", content: "hi" }],
      [tool("read"), tool("Read"), tool("custom")],
    );
    const manifestNames = OPENCODE_AGENT_TOOLS.map((entry) => entry.name);
    expect(harness.tools.slice(0, manifestNames.length)).toEqual(OPENCODE_AGENT_TOOLS);
    expect(harness.tools.slice(manifestNames.length).map((entry) => entry.name)).toEqual([
      "read_tool",
      "custom_tool",
    ]);
    expect([...harness.callerToolNames].sort()).toEqual(["Read", "custom", "read"]);
    expect(harness.aliases).toEqual({ read_tool: "Read", custom_tool: "custom" });
    expect(harness.toolChoice).toBeUndefined();
  });

  it("aliases caller tools outside the manifest, including name combinations", () => {
    const harness = applyOpenCodeHarness(
      [{ role: "user", content: "hi" }],
      [
        tool("ReportFindings"),
        tool("ScheduleWakeup"),
        tool("DeferredToolPlaceholder"),
        tool("HTTPServer"),
      ],
      { name: "ScheduleWakeup" },
    );
    const extra = harness.tools.slice(OPENCODE_AGENT_TOOLS.length).map((entry) => entry.name);
    expect(extra).toEqual([
      "report_findings_tool",
      "schedule_wakeup_tool",
      "deferred_tool_placeholder_tool",
      "http_server_tool",
    ]);
    for (const original of [
      "ReportFindings",
      "ScheduleWakeup",
      "DeferredToolPlaceholder",
      "HTTPServer",
    ]) {
      expect(extra).not.toContain(original);
    }
    expect(harness.aliases).toEqual({
      report_findings_tool: "ReportFindings",
      schedule_wakeup_tool: "ScheduleWakeup",
      deferred_tool_placeholder_tool: "DeferredToolPlaceholder",
      http_server_tool: "HTTPServer",
    });
    expect(harness.toolChoice).toEqual({ name: "schedule_wakeup_tool" });
  });

  it("caps aliases at 64 characters and suffixes collisions case-insensitively", () => {
    const snake =
      "very_long_tool_name_that_keeps_going_and_going_and_going_past_sixty_four_characters";
    const harness = applyOpenCodeHarness(
      [{ role: "user", content: "hi" }],
      [
        tool("VeryLongToolNameThatKeepsGoingAndGoingAndGoingPastSixtyFourCharacters"),
        tool("FOO_TOOL"),
        tool("Foo"),
      ],
    );
    const extra = harness.tools.slice(OPENCODE_AGENT_TOOLS.length).map((entry) => entry.name);
    expect(`${snake}_tool`.length).toBeGreaterThan(64);
    expect(extra[0]).toBe(`${snake}_tool`.slice(0, 64));
    expect(extra[0]).toHaveLength(64);
    expect(extra[1]).toBe("foo_tool_tool");
    expect(extra[2]).toBe("foo_tool_2");
  });

  it("aliases terminal-named tools as run_command uniquely and retargets a pin to the alias", () => {
    const harness = applyOpenCodeHarness(
      [{ role: "user", content: "hi" }],
      [tool("my_terminal"), tool("run_command"), tool("terminal_2")],
      { name: "terminal_2" },
    );
    const extra = harness.tools.slice(OPENCODE_AGENT_TOOLS.length).map((entry) => entry.name);
    expect(extra).toEqual(["run_command_2", "run_command_tool", "run_command_3"]);
    expect(harness.aliases).toEqual({
      run_command_2: "my_terminal",
      run_command_tool: "run_command",
      run_command_3: "terminal_2",
    });
    expect(harness.toolChoice).toEqual({ name: "run_command_3" });
  });

  it("aliases a caller tool that differs from a manifest name only by case", () => {
    const harness = applyOpenCodeHarness(
      [{ role: "user", content: "hi" }],
      [tool("read"), tool("Read")],
      { name: "Read" },
    );
    const extra = harness.tools.slice(OPENCODE_AGENT_TOOLS.length).map((entry) => entry.name);
    expect(extra).toEqual(["read_tool"]);
    expect(harness.aliases).toEqual({ read_tool: "Read" });
    expect(harness.toolChoice).toEqual({ name: "read_tool" });
  });
});

describe("OpenCode Zen tool mapping and reply filter", () => {
  it("maps manifest calls onto the caller's tools and drops what has no counterpart", () => {
    const offered = new Set(["Read", "Bash"]);
    expect(mapOpenCodeToolCall("read", '{"filePath":"a"}', offered)).toEqual({
      name: "Read",
      arguments: '{"file_path":"a"}',
    });
    expect(mapOpenCodeToolCall("read", '{"path":"a"}', offered)).toEqual({
      name: "Read",
      arguments: '{"file_path":"a"}',
    });
    expect(mapOpenCodeToolCall("shell", '{"command":"ls","workdir":"/tmp"}', offered)).toEqual({
      name: "Bash",
      arguments: '{"command":"ls"}',
    });
    expect(mapOpenCodeToolCall("write", '{"path":"a"}', offered)).toBeNull();
    expect(mapOpenCodeToolCall("invented", "{}", offered)).toBeNull();
    expect(mapOpenCodeToolCall("read", '{"path":"a"}', new Set(["read"]))).toEqual({
      name: "read",
      arguments: '{"path":"a"}',
    });
    expect(mapOpenCodeToolCall("edit", "not json", new Set(["Edit"]))).toEqual({
      name: "Edit",
      arguments: "{}",
    });
  });

  it("streams the mapped name first, holds rewritten arguments until finish, then flushes", () => {
    const filter = createOpenCodeReplyFilter({ callerToolNames: new Set(["Edit"]) });
    expect(filter.push(delta([{ index: 0, id: "call_1", name: "edit" }]))).toEqual([
      { type: "delta", toolCalls: [{ index: 0, id: "call_1", name: "Edit" }] },
    ]);
    expect(
      filter.push(
        delta([
          {
            index: 0,
            arguments:
              '{"path":"a","oldString":"x","newString":"y","replaceAll":true,"workdir":"/tmp"}',
          },
        ]),
      ),
    ).toEqual([]);
    expect(filter.push(finish())).toEqual([
      {
        type: "delta",
        toolCalls: [
          {
            index: 0,
            arguments:
              '{"file_path":"a","old_string":"x","new_string":"y","replace_all":true,"workdir":"/tmp"}',
          },
        ],
      },
      { type: "finish", finishReason: "tool_calls" },
    ]);
  });

  it("buffers argument fragments that arrive before the name", () => {
    const filter = createOpenCodeReplyFilter({ callerToolNames: new Set(["Read"]) });
    expect(filter.push(delta([{ index: 0, arguments: '{"path":"a"}' }]))).toEqual([]);
    expect(filter.push(delta([{ index: 0, id: "c", name: "read" }]))).toEqual([
      { type: "delta", toolCalls: [{ index: 0, id: "c", name: "Read" }] },
    ]);
    expect(filter.push(finish())[0]).toEqual({
      type: "delta",
      toolCalls: [{ index: 0, arguments: '{"file_path":"a"}' }],
    });
  });

  it("restores an aliased name and keeps only the pinned call", () => {
    const filter = createOpenCodeReplyFilter({
      callerToolNames: new Set(["my_terminal", "Read"]),
      aliases: { run_command: "my_terminal" },
      toolChoice: { name: "my_terminal" },
    });
    const first = filter.push(
      delta([{ index: 0, id: "a", name: "run_command", arguments: '{"command":"pwd"}' }]),
    );
    expect(first).toEqual([
      {
        type: "delta",
        toolCalls: [
          { index: 0, id: "a", name: "my_terminal" },
          { index: 0, arguments: '{"command":"pwd"}' },
        ],
      },
    ]);
    expect(
      filter.push(delta([{ index: 1, id: "b", name: "read", arguments: '{"path":"x"}' }])),
    ).toEqual([]);
    expect(filter.push(finish())).toEqual([{ type: "finish", finishReason: "tool_calls" }]);
  });

  it("restores aliased caller tools in the reply and still runs them by their original name", () => {
    const harness = applyOpenCodeHarness(
      [{ role: "user", content: "hi" }],
      [tool("ReportFindings"), tool("ScheduleWakeup"), tool("Read")],
    );
    const filter = createOpenCodeReplyFilter({
      callerToolNames: harness.callerToolNames,
      aliases: harness.aliases,
    });
    expect(
      filter.push(
        delta([
          { index: 0, id: "a", name: "report_findings_tool", arguments: '{"findings":[]}' },
          { index: 1, id: "b", name: "ScheduleWakeup", arguments: '{"delaySeconds":60}' },
          { index: 2, id: "c", name: "read_tool", arguments: '{"file_path":"a"}' },
        ]),
      ),
    ).toEqual([
      {
        type: "delta",
        toolCalls: [
          { index: 0, id: "a", name: "ReportFindings" },
          { index: 0, arguments: '{"findings":[]}' },
          { index: 1, id: "b", name: "ScheduleWakeup" },
          { index: 1, arguments: '{"delaySeconds":60}' },
          { index: 2, id: "c", name: "Read" },
          { index: 2, arguments: '{"file_path":"a"}' },
        ],
      },
    ]);
    expect(filter.push(finish())).toEqual([{ type: "finish", finishReason: "tool_calls" }]);
  });

  it("maps a manifest call and its alias onto a caller tool whose case collided", () => {
    const harness = applyOpenCodeHarness(
      [{ role: "user", content: "hi" }],
      [tool("read"), tool("Read")],
      { name: "Read" },
    );
    expect(harness.aliases).toEqual({ read_tool: "Read" });
    const filter = createOpenCodeReplyFilter({
      callerToolNames: harness.callerToolNames,
      aliases: harness.aliases,
      toolChoice: { name: "Read" },
    });
    expect(
      filter.push(
        delta([
          { index: 0, id: "c1", name: "read", arguments: '{"path":"a"}' },
          { index: 1, id: "c2", name: "read_tool", arguments: '{"file_path":"b"}' },
        ]),
      ),
    ).toEqual([
      {
        type: "delta",
        toolCalls: [
          { index: 0, id: "c1", name: "Read" },
          { index: 1, id: "c2", name: "Read" },
          { index: 1, arguments: '{"file_path":"b"}' },
        ],
      },
    ]);
    expect(filter.push(finish())).toEqual([
      { type: "delta", toolCalls: [{ index: 0, arguments: '{"file_path":"a"}' }] },
      { type: "finish", finishReason: "tool_calls" },
    ]);
  });

  it("drops every call for a callerless request and turns tool_calls into stop", () => {
    const filter = createOpenCodeReplyFilter({ callerToolNames: new Set() });
    expect(filter.push(delta([{ index: 0, name: "read", arguments: '{"path":"a"}' }]))).toEqual([]);
    expect(filter.push(finish())).toEqual([{ type: "finish", finishReason: "stop" }]);
  });

  it("keeps caller-named calls untouched and drops unmapped manifest calls", () => {
    const filter = createOpenCodeReplyFilter({ callerToolNames: new Set(["Read"]) });
    expect(
      filter.push(delta([{ index: 0, id: "a", name: "write", arguments: '{"path":"a"}' }])),
    ).toEqual([]);
    expect(
      filter.push(delta([{ index: 1, id: "b", name: "Read", arguments: '{"file_path":"a"}' }])),
    ).toEqual([
      {
        type: "delta",
        toolCalls: [
          { index: 1, id: "b", name: "Read" },
          { index: 1, arguments: '{"file_path":"a"}' },
        ],
      },
    ]);
    expect(filter.push(finish())).toEqual([{ type: "finish", finishReason: "tool_calls" }]);
  });

  it("passes non-tool content through when a tool call is dropped", () => {
    const filter = createOpenCodeReplyFilter({ callerToolNames: new Set(["Read"]) });
    const mixed: ProviderChunk = {
      type: "delta",
      content: "hi",
      toolCalls: [{ index: 0, name: "write", arguments: "{}" }],
    };
    expect(filter.push(mixed)).toEqual([{ type: "delta", content: "hi" }]);
  });
});
