// Update individual scalar fields in a user TOML file. Validate the entire semantic diff before replacing it.
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { HookSource } from "@agent-bridge/adapter";
import { isJsonObject, type JsonObject, parseJson, utf8DecodeStrict } from "@agent-bridge/protocol";
import { parseToml } from "../../platform/agent-config.js";
import { replaceIfCurrent, snapshot } from "./files.js";
import { type HookFile, hookCommand, ownsHookCommand, type ReconcileMode } from "./plan.js";

type Entry = ReturnType<NonNullable<HookSource["tomlTrust"]>>["entries"][number];
const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const key = (name: string) => (/^[\w-]+$/.test(name) ? name : JSON.stringify(name));

function section(root: JsonObject, names: string[], remove: boolean): JsonObject | undefined {
  let node = root;
  for (const name of names) {
    if (!Object.hasOwn(node, name) && !remove) node[name] = {};
    const child = node[name];
    if (!isJsonObject(child)) return;
    node = child;
  }
  return node;
}

function edit(lines: string[], root: JsonObject, { table, field, value }: Entry, remove: boolean) {
  const exists = section(root, table, true) !== undefined;
  const target = section(root, table, remove);
  if (!target || (remove ? target[field] !== value : target[field] === value)) return;
  const header = "[" + table.map(key).join(".") + "]";
  const start = lines.findIndex((line) => line.trim() === header);
  const assignment = field + " = " + JSON.stringify(value);
  if (start < 0) {
    if (!remove && !exists) {
      lines.push(header, assignment, "");
      target[field] = value;
    }
    return;
  }
  editAssignment({ lines, start, target, root }, { table, field, value }, remove);
}

function removeHeader(lines: string[], start: number, root: JsonObject, table: string[]) {
  lines.splice(start, lines[start + 1] === "" ? 2 : 1);
  const parent = section(root, table.slice(0, -1), true);
  if (parent) delete parent[table.at(-1) ?? ""];
}

function editAssignment({ lines, start, target, root }: { lines: string[]; start: number; target: JsonObject; root: JsonObject }, { table, field, value }: Entry, remove: boolean) {
  const assignment = field + " = " + JSON.stringify(value);
  const pattern = new RegExp("^(\\s*" + field + "\\s*=\\s*)(?:\"[^\"]*\"|'[^']*')(\\s*(?:#.*)?)$");
  let index = start + 1;
  for (; index < lines.length && !lines[index]?.trimStart().startsWith("["); index++) {
    const match = pattern.exec(lines[index] ?? "");
    if (!match) continue;
    if (remove) {
      delete target[field];
      lines.splice(index, 1);
      if (Object.keys(target).length === 0 && index === start + 1) {
        removeHeader(lines, start, root, table);
      }
    } else {
      target[field] = value;
      lines[index] = match[1] + JSON.stringify(value) + match[2];
    }
    return;
  }
  if (!remove && !Object.hasOwn(target, field)) {
    target[field] = value;
    lines.splice(start + 1, 0, assignment);
  }
}

function render(text: string, entries: Entry[], remove: boolean) {
  const root = parseToml(text);
  if (!isJsonObject(root)) return;
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text ? text.split(eol) : [];
  for (const entry of entries) edit(lines, root, entry, remove);
  const next = lines.join(eol);
  const checked = parseToml(next);
  if (!isJsonObject(checked)) return;
  // Removing the last entry may also drop its implicit (empty) parent tables.
  if (remove)
    for (const { table } of entries) {
      const parent = table.slice(0, -1);
      if (section(root, parent, true)) section(checked, parent, false);
    }
  if (!isDeepStrictEqual(root, checked)) return;
  if (entries.some(({ table, field, value }) => (section(root, table, true)?.[field] === value) === remove)) return;
  return next;
}

export async function reconcileTrust(file: HookFile & { target: { path: string } }, installed: string, mode: ReconcileMode, now: number, platform: NodeJS.Platform = process.platform) {
  const trust = file.source.tomlTrust;
  if (!trust || !installed) return "ok";
  const parsed = parseJson(installed);
  if (!parsed.ok || !isJsonObject(parsed.value)) return "needs_trust";
  const remove = mode === "uninstall";
  const command = hookCommand(file, platform);
  const plan = trust(file.target.path, parsed.value, remove ? (cmd) => ownsHookCommand(cmd, platform) : (cmd) => cmd === command, digest);
  if (!remove && plan.entries.length !== file.source.required.length) return "needs_trust";
  if (!plan.entries.length) return "ok";
  return publish(plan, mode, now);
}

async function publish(plan: { path: string; entries: Entry[] }, mode: ReconcileMode, now: number) {
  const remove = mode === "uninstall";
  for (;;) {
    const before = await snapshot(plan.path);
    const text = before.bytes === undefined ? "" : utf8DecodeStrict(before.bytes);
    const after = text === undefined ? undefined : render(text, plan.entries, remove);
    if (after === undefined) return "needs_trust";
    if (after === text) return "ok";
    if (mode === "check") return "needs_repair";
    if (await replaceIfCurrent(plan.path, before, after, now)) return "repaired";
  }
}
