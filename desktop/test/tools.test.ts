import { describe, expect, test } from "bun:test";
import { ansiRuns, stripAnsi } from "../../design/fixtures/ansi.js";
import sample from "../../design/fixtures/sample.json";
import { isLong, type Part, PREVIEW_LINES, partLines, preview, type Step, toolDetail } from "../../design/fixtures/tools.js";
import transcriptsEn from "../../design/fixtures/transcripts.en.json";
import transcripts from "../../design/fixtures/transcripts.json";
import en from "../../design/strings/en.json";
import { makeT, toolTime } from "../../design/strings/format.js";
import zh from "../../design/strings/zh.json";

interface Turn {
  steps?: Step[];
  changes?: { path: string; add: number; del: number; diff: string[] }[];
}
type Doc = { sessions: Record<string, { turns: Turn[] }> };

/** The sample transcripts as this test reads them; their JSON types the turns loosely. */
function doc(json: unknown): Doc {
  return json as Doc;
}

function stepsOf(doc: Doc) {
  return Object.entries(doc.sessions).flatMap(([id, s]) => s.turns.flatMap((turn, ti) => (turn.steps ?? []).map((step, si) => ({ where: `${id}/${ti}/${si}`, step, turn }))));
}

/** A part with something in it to read. */
function hasContent(part: Part): boolean {
  switch (part.kind) {
    case "command":
      return part.command !== "" && (part.lines.length > 0 || part.exit !== undefined);
    case "diff":
      return part.change.diff.length > 0;
    case "file":
    case "output":
    case "error":
      return part.lines.length > 0;
    case "files":
      return part.files.length > 0;
    case "matches":
      return part.query !== "";
    case "todo":
      return true;
    case "input":
      return part.entries.length > 0;
    case "thinking":
      return part.markdown !== "";
  }
}

describe("tool details", () => {
  test.each([
    ["zh", transcripts],
    ["en", transcriptsEn],
  ])("%s: every expandable tool row has content, and each creation names a sample session", (_, json) => {
    const steps = stepsOf(doc(json));
    expect(steps.length).toBeGreaterThan(30);
    for (const { where, step, turn } of steps) {
      const parts = toolDetail(step, turn);
      if (step.tool === "create") {
        expect({ where, parts, named: sample.sessions.some((s) => s.id === step.session) }).toEqual({ where, parts: [], named: true });
        continue;
      }
      // Duration-only thoughts have no disclosure (components §6, D100).
      if (step.tool === "think" && !step.thinking?.trim()) {
        expect({ where, parts }).toEqual({ where, parts: [] });
        continue;
      }
      expect({ where, empty: parts.length === 0 || !parts.every(hasContent) }).toEqual({ where, empty: false });
    }
  });

  test("both languages have the same tools in the same places, and every kind of tool is there", () => {
    const tools = (json: unknown) => stepsOf(doc(json)).map((s) => `${s.where} ${s.step.tool}`);
    expect(tools(transcriptsEn)).toEqual(tools(transcripts));
    const kinds = new Set(stepsOf(doc(transcripts)).map((s) => s.step.tool));
    expect([...kinds].sort()).toEqual(["create", "edit", "fetch", "mcp", "other", "read", "run", "search", "think", "write"]);
  });

  test("by tool: the command with exit code; the edit's diff from the turn; input and JSON output; the error last", () => {
    const run = toolDetail({ tool: "run", label: "x", command: "bun test", output: ["a", "b"], exit: 1, ms: 412 }, {});
    expect(run).toEqual([{ kind: "command", command: "bun test", lines: ["a", "b"], exit: 1, ms: 412 }]);
    const change = { path: "src/a.ts", add: 1, del: 0, diff: ["@@ -1 +1,2 @@", " a", "+b"] };
    expect(toolDetail({ tool: "edit", label: "x", path: "src/a.ts" }, { changes: [change] })).toEqual([{ kind: "diff", change }]);
    const own = toolDetail({ tool: "edit", label: "x", path: "src/b.ts", diff: ["@@ -1 +1 @@", "-a", "+b", "+c"] }, { changes: [change] });
    expect(own).toEqual([{ kind: "diff", change: { path: "src/b.ts", add: 2, del: 1, diff: ["@@ -1 +1 @@", "-a", "+b", "+c"] } }]);
    const mcp = toolDetail({ tool: "mcp", label: "x", input: { project: "harbor", all: false }, json: { ok: true }, error: "boom\nat x" }, {});
    expect(mcp).toEqual([
      {
        kind: "input",
        entries: [
          ["project", "harbor"],
          ["all", "false"],
        ],
      },
      { kind: "output", lines: ["{", '  "ok": true', "}"] },
      { kind: "error", lines: ["boom", "at x"] },
    ]);
  });

  test("long parts show their first lines; the sample has long output, a long diff and a long new file", () => {
    const part: Part = { kind: "output", lines: Array.from({ length: 45 }, (_, i) => `line ${i}`) };
    expect(partLines(part)).toBe(45);
    expect(isLong(part)).toBe(true);
    expect(preview(part)).toEqual({ kind: "output", lines: part.lines.slice(0, PREVIEW_LINES) });
    const short: Part = { kind: "files", files: [{ path: "a" }] };
    expect(preview(short)).toBe(short);
    const long = stepsOf(doc(transcripts)).filter(({ step, turn }) => toolDetail(step, turn).some(isLong));
    expect(long.map((s) => `${s.where} ${s.step.tool}`)).toEqual(["s01/0/3 run", "s04/1/3 run", "s08/1/0 edit", "s11/0/3 run", "s12/0/0 write"]);
  });

  test("ANSI colors become runs in the terminal palette; stripped, the text is plain", () => {
    expect(ansiRuns("\u001b[32m✓\u001b[0m ok \u001b[2m[0.1ms]\u001b[0m")).toEqual([{ text: "✓", color: "var(--t-green)" }, { text: " ok " }, { text: "[0.1ms]", dim: true }]);
    expect(ansiRuns("\u001b[1;91mfail")).toEqual([{ text: "fail", bold: true, color: "var(--t-bright-red)" }]);
    expect(stripAnsi("\u001b[31m✗\u001b[0m two")).toBe("✗ two");
  });

  test("how long a call took", () => {
    expect(toolTime(1800, makeT(zh))).toBe("1.8 秒");
    expect(toolTime(412, makeT(en))).toBe("0.4s");
    expect(toolTime(83_000, makeT(zh))).toBe("1 分 23 秒");
  });
});
