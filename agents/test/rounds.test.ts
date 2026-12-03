import { expect, it } from "vitest";
import { runToolRounds, streamedToolRounds } from "../src/rounds.ts";

it("joins safe calls in model order, waits before a write and offers a tool-free final turn", async () => {
  const log: string[] = [];
  const rounds = runToolRounds<string, string, string>(1, async function* (i, tools) {
    yield `${i}:${tools}`;
    if (!tools) return { answer: "done" };
    const release = Promise.withResolvers<void>();
    return {
      calls: [
        {
          canRunConcurrently: () => true,
          async run() {
            await release.promise;
            log.push("a");
            return "a";
          },
        },
        {
          canRunConcurrently: () => true,
          async run() {
            log.push("b");
            release.resolve();
            return "b";
          },
        },
        {
          async run() {
            log.push("write");
            return "w";
          },
        },
      ],
      record(results) {
        log.push(results.join(""));
      },
    };
  });
  expect(await rounds.next()).toEqual({ done: false, value: "0:true" });
  expect(log).toEqual([]);
  expect(await rounds.next()).toEqual({ done: false, value: "1:false" });
  expect(log).toEqual(["b", "a", "write", "abw"]);
  expect(await rounds.next()).toEqual({ done: true, value: "done" });
});

it("closing a stream closes the model without dispatching a tool", async () => {
  let closed = false;
  const rounds = runToolRounds<string, string, never>(1, async function* () {
    try {
      yield "pre";
    } finally {
      closed = true;
    }
    throw new Error("the model should not resume");
  });
  await rounds.next();
  await rounds.return("stopped");
  expect(closed).toBe(true);
});

it("does not execute calls returned when tools were disabled", async () => {
  let ran = false;
  const rounds = runToolRounds(0, async function* () {
    yield "preamble";
    return {
      calls: [
        {
          async run() {
            ran = true;
          },
        },
      ],
      record() {},
    };
  });
  expect((await rounds.next()).value).toBe("preamble");
  await expect(rounds.next()).rejects.toThrow(/no tools/);
  expect(ran).toBe(false);
});

it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])("refuses a model turn limit of %s", (n) => {
  expect(() => streamedToolRounds(n)).toThrow(RangeError);
});

it("streams both phases in order and stops even when the last tool asks to continue", async () => {
  const rounds = streamedToolRounds(2)(
    async function* () {
      yield "model";
      return "tools";
    },
    async function* (lastTurn) {
      yield `tools:${lastTurn}`;
      return "continue";
    },
  );
  for (const value of ["model", "tools:false", "model", "tools:true"]) {
    expect(await rounds.next()).toEqual({ done: false, value });
  }
  expect(await rounds.next()).toEqual({ done: true, value: "finish" });
});

it.each(["finish", "interrupt"] as const)("honors %s from either phase", async (stop) => {
  const drive = streamedToolRounds(2);
  async function* end() {
    yield "last update";
    return stop;
  }
  const modelEnds = drive(end, () => {
    throw new Error("unexpected tool call");
  });
  expect(await modelEnds.next()).toEqual({ done: false, value: "last update" });
  expect(await modelEnds.next()).toEqual({ done: true, value: stop });

  const toolsEnd = drive(async function* () {
    yield "model";
    return "tools";
  }, end);
  await toolsEnd.next();
  expect(await toolsEnd.next()).toEqual({ done: false, value: "last update" });
  expect(await toolsEnd.next()).toEqual({ done: true, value: stop });
});

it.each([
  ["model", "return"],
  ["model", "throw"],
  ["tools", "return"],
  ["tools", "throw"],
] as const)(
  "forwards an early close in %s via %s without starting more work",
  async (phase, method) => {
    const stopped = new Error("reader stopped");
    const log: string[] = [];
    async function* stream<Next extends string>(name: string, next: Next) {
      log.push(name);
      try {
        yield name;
      } catch (error) {
        expect(error).toBe(stopped);
        log.push("caught");
        throw error;
      } finally {
        log.push(`closed ${name}`);
      }
      return next;
    }
    const rounds = streamedToolRounds(2)(
      () => stream("model", "tools"),
      () => stream("tools", "continue"),
    );
    expect(log).toEqual([]);
    await rounds.next();
    if (phase === "tools") await rounds.next();
    if (method === "throw") await expect(rounds.throw(stopped)).rejects.toBe(stopped);
    else expect(await rounds.return("interrupt")).toEqual({ done: true, value: "interrupt" });
    expect((await rounds.next()).done).toBe(true);
    expect(log).toEqual([
      ...(phase === "tools" ? ["model", "closed model"] : []),
      phase,
      ...(method === "throw" ? ["caught"] : []),
      `closed ${phase}`,
    ]);
  },
);
