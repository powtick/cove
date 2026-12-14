/** A patch describes intended edits. A FileChange can supply the actual line ranges and file contents. */
import { bounded, type PathScope, scopedPath } from "@agent-bridge/adapter";
import type { JsonObject, JsonValue, KnownToolContent } from "@agent-bridge/protocol";
import { type ApplyPatchEntry, obj, str } from "./records.js";

type Diff = Extract<KnownToolContent, { type: "diff" }>;
type FileEdit = ApplyPatchEntry & { patch?: string; oldText?: string };

/** FileChange.changes is either keyed by the original absolute path or a list of changes. */
export function fileChanges(changes: JsonValue | undefined): FileEdit[] {
  const edits: FileEdit[] = [];
  const add = (path: string, entry: JsonObject) => {
    const kind = obj(entry.kind);
    const type = str(entry.kind) ?? str(kind?.type) ?? str(entry.type);
    const moved = str(kind?.move_path) ?? str(entry.move_path);
    const patch = str(entry.unified_diff) ?? str(entry.diff);
    const text = str(entry.content);
    edits.push({
      path: moved ?? path,
      change: moved !== undefined ? "move" : type === "add" || type === "delete" ? type : "modify",
      ...(moved !== undefined && { oldPath: path }),
      ...(patch && { patch }),
      ...(type === "add" && text !== undefined && { newText: text }),
      ...(type === "delete" && text !== undefined && { oldText: text }),
    });
  };
  if (Array.isArray(changes)) {
    for (const value of changes) {
      const entry = obj(value);
      if (entry && typeof entry.path === "string") add(entry.path, entry);
    }
  } else {
    for (const [path, value] of Object.entries(obj(changes) ?? {})) add(path, obj(value) ?? {});
  }
  return edits;
}

const RANGE = /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/;

/** Without ranges the agent only gave fragments. Keep distant hunks separate rather than inventing line numbers or intervening text. */
function fragments(base: Diff, hunks: readonly string[]): Diff[] {
  const blocks: Diff[] = [];
  let before: string[] = [];
  let after: string[] = [];
  const flush = () => {
    if (before.length || after.length) blocks.push({ ...base, old_text: bounded(before.join("\n")), new_text: bounded(after.join("\n")) });
    before = [];
    after = [];
  };
  for (const line of hunks) {
    if (line.startsWith("@@")) flush();
    if (line.startsWith(" ") || line.startsWith("-")) before.push(line.slice(1));
    if (line.startsWith(" ") || line.startsWith("+")) after.push(line.slice(1));
  }
  flush();
  return blocks.length ? blocks : [base];
}

function blocksFor(edit: FileEdit, scope: PathScope): Diff[] {
  const path = scopedPath(edit.path, scope);
  const old = edit.oldPath === undefined ? undefined : scopedPath(edit.oldPath, scope);
  const base: Diff = { type: "diff", path, change: edit.change, ...(old && { old_path: old }) };
  let patch = edit.patch;
  if (edit.hunks?.length) {
    if (edit.hunks.some((line) => line.startsWith("@@") && !RANGE.test(line))) return fragments(base, edit.hunks);
    patch = `${edit.hunks.join("\n")}\n`;
  }
  if (patch && RANGE.test(patch)) {
    // Current FileChange records start at the first hunk. Use the source and destination of a rename.
    const from = edit.change === "add" ? "/dev/null" : `a/${(old ?? path).path}`;
    const to = edit.change === "delete" ? "/dev/null" : `b/${path.path}`;
    patch = `--- ${from}\n+++ ${to}\n${patch}`;
  }
  if (patch && /^--- [^\n]+\n\+\+\+ [^\n]+\n@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/m.test(patch)) return [{ ...base, patch: bounded(patch) }];
  if (edit.newText !== undefined) base.new_text = bounded(edit.newText);
  if (edit.oldText !== undefined) base.old_text = bounded(edit.oldText);
  return [base];
}

export interface ToolDiff {
  blocks: Diff[];
  from: "patch" | "file_change";
}

/** Enrich a matching proposal in place, in patch order. An empty result must not erase known text. */
export function addDiff(diffs: ToolDiff[], edit: FileEdit, from: ToolDiff["from"], scope: PathScope): void {
  const blocks = blocksFor(edit, scope);
  const first = blocks[0]!;
  const other = diffs.find((d) => d.from !== from && d.blocks[0]!.path.path === first.path.path && d.blocks[0]!.old_path?.path === first.old_path?.path);
  if (!other) diffs.push({ from, blocks });
  else if (from === "file_change") {
    if (first.patch || first.old_text || first.new_text) other.blocks = blocks;
    other.from = from;
  }
}
