import { describe, expect, test } from "bun:test";
import type { ProcessItem, Step } from "../src/renderer/src/conversation";
import { blocksOf, endsInGroup, groupCounts, type ProcessBlock, type ProcessRow, sentenceCase, stepFailure, stepProgress } from "../src/renderer/src/data/process";
import { makeT, STRINGS } from "../src/renderer/src/shared";

const rows = (items: ProcessItem[]): ProcessRow[] => items.map((step, at) => ({ at, step }));
const tool = (id: string, kind: string, extra: Partial<Step> = {}): Step => ({ id, tool: kind === "execute" ? "run" : kind === "read" ? "read" : "other", kind, label: `${kind} ${id}`, ...extra });
const thought = (id: string, extra: Partial<Step> = {}): Step => ({ id, tool: "think", label: "", ms: 1200, ...extra });
const note = (id: string): ProcessItem => ({ tool: "commentary", id, text: `Checking ${id}` });
const ids = (blocks: ProcessBlock[]) => blocks.map((b) => (b.kind === "item" ? b.row.step.id : `group:${b.rows.map((r) => r.step.id).join(",")}`));
const group = (block: ProcessBlock | undefined) => {
  if (block?.kind !== "group") throw new Error("expected a group");
  return block;
};

describe("process groups (components §6 Process group)", () => {
  test("tool calls and thinking between two commentaries fold into one group, in order", () => {
    const blocks = blocksOf(
      rows([
        note("c1"),
        thought("r1", { thinking: "Plan", summary: true }),
        tool("t1", "read"),
        tool("t2", "execute"),
        thought("r2"),
        tool("t3", "read"),
        note("c2"),
        tool("t4", "edit"),
        note("c3"),
        thought("r3"),
      ]),
    );
    // Everything between two commentaries is one group, a lone call or thought too: the line never changes shape.
    expect(ids(blocks)).toEqual(["c1", "group:r1,t1,t2,r2,t3", "c2", "group:t4", "c3", "group:r3"]);
    const first = group(blocks[1]);
    expect(first.summary.all).toEqual({
      counts: [
        { category: "read", n: 2 },
        { category: "run", n: 1 },
      ],
      thoughts: 2,
    });
    expect(first.summary.current.id).toBe("t3");
    expect(group(blocksOf(rows([thought("r"), tool("x", "execute")]))[0]).summary.beforeCurrent).toEqual({ counts: [], thoughts: 1 });
    expect(first.summary.beforeCurrent).toEqual({
      counts: [
        { category: "read", n: 1 },
        { category: "run", n: 1 },
      ],
      thoughts: 2,
    });
  });

  test("a call still running leads its group even after a later parallel call finished", () => {
    const summary = group(blocksOf(rows([tool("a", "read"), tool("b", "execute", { running: true }), tool("c", "read")]))[0]).summary;
    expect(summary.current.id).toBe("b");
    expect(summary.beforeCurrent).toEqual({ counts: [{ category: "read", n: 2 }], thoughts: 0 });
  });

  test("the running turn ends in a group only while its latest entry joins one", () => {
    expect(endsInGroup({ kind: "process", item: tool("x", "execute", { running: true }) })).toBe(true);
    expect(endsInGroup({ kind: "process", item: thought("r") })).toBe(true);
    expect(endsInGroup({ kind: "process", item: note("c") })).toBe(false);
    expect(endsInGroup({ kind: "process", item: tool("ask", "other", { waiting: true }) })).toBe(false);
    expect(endsInGroup({ kind: "process", item: tool("bg", "execute", { background: "task-1" }) })).toBe(false);
    expect(endsInGroup(undefined)).toBe(false);
  });

  test("creations, background work and still-actionable calls stand alone and split groups", () => {
    const blocks = blocksOf(
      rows([
        tool("t1", "read"),
        tool("t2", "search"),
        tool("bg", "execute", { background: "task-1" }),
        tool("t3", "fetch"),
        { ...tool("t4", "other"), tool: "mcp" },
        tool("t5", "web_search"),
        { id: "c", tool: "create", label: "Created" },
        tool("ask", "other", { waiting: true }),
      ]),
    );
    expect(ids(blocks)).toEqual(["group:t1,t2", "bg", "group:t3,t4,t5", "c", "ask"]);
    expect(group(blocks[2]).summary.all.counts).toEqual([
      { category: "fetch", n: 1 },
      { category: "tool", n: 1 },
      { category: "search", n: 1 },
    ]);
  });

  test("the line reads as counts, and a failed latest step names its reason", () => {
    for (const lang of ["en", "zh"] as const) {
      const t = makeT(STRINGS[lang]);
      const summary = group(blocksOf(rows([tool("a", "read"), tool("b", "read"), tool("c", "execute"), thought("d"), thought("e")]))[0]).summary;
      const all = sentenceCase(groupCounts(t, summary.all));
      expect(all).toBe(lang === "en" ? "Read 2 files, ran 1 command, thought 2 times" : "读取 2 个文件，运行 1 条命令，思考 2 次");
      expect(groupCounts(t, { counts: [{ category: "search", n: 1 }], thoughts: 1 })).toBe(lang === "en" ? "searched once, thought once" : "搜索 1 次，思考 1 次");
    }
    const t = makeT(STRINGS.en);
    expect(stepFailure(t, "bun test", tool("x", "execute", { error: "command not found\nmore", failed: true }))).toBe("bun test failed: command not found");
    expect(stepFailure(t, "bun test", tool("x", "execute", { exit: 2 }))).toBe("bun test failed: Exit code 2");
    expect(stepFailure(t, "bun test", tool("x", "execute", { failed: true }))).toBe("bun test failed");
    expect(stepFailure(t, "bun test", tool("x", "execute", { error: "\n  \nboom" }))).toBe("bun test failed: boom");
  });

  test("a running step reads as the Working row words it", () => {
    const zh = makeT(STRINGS.zh);
    expect(stepProgress(zh, tool("x", "execute", { command: "bun test" }))).toBe("正在运行 bun test");
    expect(stepProgress(zh, tool("x", "read", { files: [{ path: "src/data/a.ts" }] }))).toBe("正在读 a.ts");
    expect(stepProgress(zh, thought("r"))).toBe("正在思考");
    // Without structured input the call's own title names it.
    expect(stepProgress(zh, tool("x", "other", { label: "deploy · list_targets" }))).toBe("正在处理 deploy · list_targets");
    expect(stepProgress(makeT(STRINGS.en), tool("x", "execute", { command: "bun test" }))).toBe("Running bun test");
  });
});
