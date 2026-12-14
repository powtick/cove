import { expect, test } from "bun:test";
import type { Command, ToolContent } from "@agent-bridge/protocol";
import { SHARED_CONSTANTS } from "@cove/backend/ops";
import { completeChange, diffRows, editsOf } from "../../design/fixtures/diffs.js";
import { completePart, isLong, partLines, preview, readerOutput, toolDetail } from "../../design/fixtures/tools.js";
import { itemContent, itemContentLimit } from "../src/renderer/src/data/session-actions";
import { stepOf } from "../src/renderer/src/data/steps";
import { timelineOf } from "../src/renderer/src/data/timeline";
import { scoped } from "../src/renderer/src/data/view";
import { backgroundFixture, context } from "./background-fixture";

const limit = SHARED_CONSTANTS.item_content_max_bytes;
const bytes = (text: string) => new TextEncoder().encode(text).length;
const value = (text: string) => ({ text, bytes: bytes(text) });
const cut = (text: string) => ({ text: "head\n…\ntail", bytes: bytes(text), truncated: "bridge" as const });
const edit = (content: ToolContent[]) => ({ type: "tool_call", name: "Edit", kind: "edit", call_id: "call", status: "completed", title: "Edit files", input: {}, content }) as const;

test("one change per file in this call, with the original content index and scoped byte offsets", async () => {
  const { runtime, feed } = await backgroundFixture();
  const snapshot = feed.store.getState().snapshot!;
  const user = snapshot.items.find((i) => i.body.type === "user_message")!;
  const first = "--- a/two.ts\r\n+++ b/two.ts\r\n@@ -7 +8 @@\r\n---old😀\r";
  const second = "\n+++new\n\\ No newline at end of file\n";
  const body = edit([
    { type: "text", text: value("edit") },
    { type: "diff", path: { path: "two.ts" }, change: "modify", patch: cut(first + second) },
    { type: "diff", path: { path: "gone.ts" }, change: "delete", old_text: value("gone\n") },
    { type: "diff", path: { path: "two.ts" }, change: "modify", old_text: value("x\n"), new_text: value("y\n") },
  ]);
  const later = edit([{ type: "diff", path: { path: "two.ts" }, change: "modify", new_text: value("later") }]);
  const items = [user, { ...user, id: "tool-1", pos: user.pos + 1, body }, { ...user, id: "tool-2", pos: user.pos + 2, body: later }];
  const session = { ...snapshot.session, capabilities: { "item.full_content@1": {} } };
  const turn = timelineOf({ ...snapshot, items, session }, context).transcript.turns.at(-1)!;
  const step = turn.steps![0]!;
  if (step.tool !== "edit") throw new Error("missing edit");
  const files = toolDetail(step, turn);
  expect(files).toHaveLength(2);
  expect(step.edits?.map((c) => c.path)).toEqual(["two.ts", "gone.ts"]);
  expect(step.edits?.[1]).toMatchObject({ diff: ["-gone"], deleted: true });
  const file = step.edits![0]!;
  expect(file.diff).toEqual(["head", "-x", "+y"]);
  const source = step.source!;
  expect(source).toEqual({ session: scoped(context.hubId, session.id), item: "tool-1", rev: user.rev, epoch: snapshot.cursor.epoch });
  const calls: Command[] = [];
  runtime.link(context.hubId)!.command = async (command) => {
    calls.push(command);
    const start = calls.length === 1;
    return { text: start ? first : second, offset: start ? 0 : bytes(first), total_bytes: bytes(first + second), eof: !start };
  };
  const full = await completeChange(file, itemContent.bind(null, runtime, source), limit);
  expect(calls).toEqual([0, bytes(first)].map((offset) => ({ method: "item/content", params: { session: session.id, item: "tool-1", field: "content.1", offset, length: 256 * 1024 } })));
  expect(full.diff).toEqual(["@@ -7 +8 @@", "---old😀", "+++new", "\\ No newline at end of file", "-x", "+y"]);
  const rows = diffRows(full.diff);
  expect(rows.map((row) => row.number)).toEqual([null, 7, 8, null, 8, 9]);
  expect(rows[0]?.kind).toBe("hunk");
  expect(rows[3]).toEqual({ kind: "marker", number: null, sign: "", text: "\\ No newline at end of file" });
  expect([full.add, full.del]).toEqual([2, 2]);
  expect(stepOf(body).edits?.[0]).toMatchObject({ partial: true });
});

test("new files are numbered, removed files use old lines, and an old fragment cannot be replaced by the new one", async () => {
  const text = Array.from({ length: 21 }, (_, i) => `line ${i + 1}\n`).join("");
  const files = editsOf(
    [
      { field: "content.0", path: { path: "a" }, change: "add", new_text: cut(text) },
      { field: "content.1", path: { path: "b" }, change: "delete", old_text: cut(text) },
      { field: "content.2", path: { path: "c" }, change: "modify", old_text: { ...value("short"), truncated: "agent" }, new_text: cut(text) },
    ],
    true,
  );
  const calls: string[] = [];
  for (const file of files) {
    const change = await completeChange(
      file,
      async (field) => {
        calls.push(field);
        return { text, offset: 0, total_bytes: bytes(text), eof: true };
      },
      limit,
    );
    const part = { kind: "diff", change } as const;
    expect(partLines(preview(part))).toEqual(20);
    expect(isLong(preview(part))).toBeFalse();
    expect(diffRows(change.diff).at(-1)?.number).toBe(21);
    if (file.path === "a") expect(change).toMatchObject({ add: 21, del: 0, diff: expect.arrayContaining([" line 21"]) });
    if (file.path === "b") expect(change).toMatchObject({ del: 21, diff: expect.arrayContaining(["-line 21"]) });
    if (file.path === "c") expect(change).toMatchObject({ partial: true, diff: expect.arrayContaining(["-short", "+line 21"]) });
  }
  expect(calls).toEqual(["content.0", "content.1", "content.2"]);
});

test("a stalled, incomplete or displaced page is not a complete change", async () => {
  const [file] = editsOf([{ field: "content.1", path: { path: "a" }, change: "modify", patch: cut("ab") }], true);
  for (const page of [
    { text: "", offset: 0, eof: false },
    { text: "a", offset: 0, eof: true },
    { text: "ab", offset: 1, eof: true },
  ]) {
    await expect(completeChange(file!, async () => ({ ...page, total_bytes: 2 }), limit)).rejects.toThrow("Invalid item/content");
  }
});

test("a new-file patch is a plain numbered preview, and unavailable cuts never start a read", () => {
  const patch = "--- /dev/null\n+++ b/new.ts\n@@ -0,0 +1,2 @@\n+first\n+++i\n";
  const files = stepOf(
    edit([
      { type: "diff", path: { path: "new.ts" }, change: "add", patch: value(patch) },
      { type: "diff", path: { path: "empty.ts" }, change: "delete" },
      { type: "diff", path: { path: "short.ts" }, change: "modify", old_text: { ...value("short"), truncated: "agent" } },
      { type: "diff", path: { path: "both.ts" }, change: "modify", old_text: cut("original"), new_text: value("available") },
    ]),
    { item: "item", session: "session", epoch: 1, rev: 1 },
  ).edits!;
  expect(files[0]).toMatchObject({ add: 2, del: 0, diff: [" first", " ++i"] });
  expect(files[1]).toMatchObject({ deleted: true, diff: [] });
  expect(files.slice(2).every((file) => file.partial)).toBeTrue();
  expect(files.some((file) => file.pending)).toBeFalse();
});

for (const extra of [1, 0]) {
  test(extra ? "stopping at the shared byte limit keeps the prefix and marks it partial" : "EOF exactly at the shared byte limit is complete", async () => {
    const total = limit + extra;
    const [file] = editsOf(
      [
        {
          field: "content.1",
          path: { path: "big" },
          change: "add",
          new_text: { text: "head\n…\ntail", bytes: total, truncated: "bridge" },
        },
      ],
      true,
    );
    let returned = 0;
    const loaded = await completeChange(
      file!,
      async (field, offset, length) => {
        expect(field).toBe("content.1");
        expect(offset).toBe(returned);
        expect(offset + length).toBeLessThanOrEqual(limit);
        // A short first page forces the last request to be smaller than a regular page.
        const size = offset === 0 ? 5 : length;
        returned += size;
        return { text: "x".repeat(size), offset, total_bytes: total, eof: returned === total };
      },
      itemContentLimit(null, "sample"),
    );
    expect(returned).toBe(limit);
    expect(loaded.diff).toHaveLength(1);
    expect(loaded.diff[0]?.length).toBe(limit + 1); // One leading space for the context column.
    expect(!!loaded.partial).toBe(extra > 0);
    expect(loaded.pending).toBeUndefined();
  });
}

test("command output and the phone reader stop before a split UTF-8 scalar", async () => {
  const text = "a😀";
  const source = { session: "s", epoch: 1, item: "tool", rev: 2 };
  const step = stepOf({ ...edit([{ type: "command", command: "test", output: cut(text) }]), kind: "execute" }, source);
  const [part] = toolDetail(step, {});
  const lengths: number[] = [];
  const shown = await completePart(
    part!,
    async (field, offset, length) => {
      expect(field).toBe("content.0");
      lengths.push(length);
      return { text: offset === 0 ? "a" : "", offset, total_bytes: bytes(text), eof: false };
    },
    3,
  );
  expect(lengths).toEqual([3, 2]);
  expect(shown).toMatchObject({ kind: "command", lines: ["a"], partial: true });
  const sample = { tool: "run" as const, label: "test", output: [text] };
  expect(readerOutput(sample, 3)).toMatchObject({ output: ["a"], outputState: { partial: true } });
  expect(readerOutput(sample, bytes(text))).toBe(sample);
});

test("a full output page keeps other agent-cut text and the original output field", async () => {
  const source = { session: "s", epoch: 1, item: "tool", rev: 2 };
  const body = { ...edit([{ type: "text", text: { ...value("agent"), truncated: "agent" } }]), kind: "fetch" as const, output: cut("done") };
  const part = toolDetail(stepOf(body, source), {}).find((p) => p.kind === "output");
  const shown = await completePart(
    part!,
    async (field, offset) => {
      expect(field).toBe("output");
      return { text: "done", offset, total_bytes: 4, eof: true };
    },
    4,
  );
  expect(shown).toEqual({ kind: "output", lines: ["agent", "done"], partial: true });
  expect(toolDetail(stepOf(body), {}).at(-1)).toMatchObject({ kind: "output", partial: true });
});
