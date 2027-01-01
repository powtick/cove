import { type EventTrigger, eventOf, type OpParams, type PluginAccount } from "../../ops/index.js";
import type { SqlRunner } from "../../platform/db.js";
import { identities } from "../db/repos/plugin-accounts.js";
import { pluginsById } from "../db/repos/plugins.js";
import type { TaskRow } from "../db/repos/tasks.js";
import { Refused } from "../outcome.js";

// A phone without account selection sends every trigger, even for a rename.
// Project only what it could see. An unchanged list may contain repeated folder IDs.
function sameSources(before: EventTrigger, next: EventTrigger) {
  return before.sources?.length === next.sources?.length && (!before.sources || before.sources.every((s, i) => s.id === next.sources?.[i]?.id && s.name === next.sources[i]?.name));
}

function restoreMixed(original: PluginAccount[], proposed: PluginAccount[] | undefined) {
  // All folders of a subset of accounts cannot be represented by a single account filter.
  if (!proposed) throw new Refused("invalid_params");
  const owners = new Map<string, string | undefined>();
  for (const s of original) {
    if (owners.has(s.id) && owners.get(s.id) !== s.account) owners.set(s.id, undefined);
    else owners.set(s.id, s.account);
  }
  return proposed.map((s) => {
    const account = owners.get(s.id);
    if (!account) throw new Refused("invalid_params");
    return { ...s, account };
  });
}

async function restore(tx: SqlRunner, before: EventTrigger, next: EventTrigger): Promise<EventTrigger> {
  if (before.unavailable || sameSources(before, next)) return { ...before, types: next.types };
  const { sources } = next;
  const event = { kind: next.kind, plugin: next.plugin, types: next.types };
  const owners = new Set(before.sources?.map((s) => s.account));
  if (!before.account && owners.size > 1) return { ...event, sources: restoreMixed(before.sources ?? [], sources) };
  const account = before.account ?? before.sources?.[0]?.account;
  if (!account) return next;
  if (sources) {
    const scoped = before.account ? { ...event, account } : event;
    return { ...scoped, sources: sources.map((s) => ({ ...s, account })) };
  }
  if (!before.account) {
    const [root] = await pluginsById(tx, [before.plugin]);
    const slots = root && (await identities(tx, root));
    if (slots?.length === 1 && slots[0]?.account?.id === account) return event;
  }
  return { ...event, account };
}

/** Called only after locking the current task and checking its version. */
export async function editedTriggers(tx: SqlRunner, task: TaskRow, edit: OpParams<"task/update">) {
  const { triggers } = edit.changes;
  if (!triggers) return task.triggers;
  if (edit.account_selection) return triggers;
  const before = eventOf(task.triggers);
  const next = eventOf(triggers);
  if (!before || !next || before.plugin !== next.plugin) return triggers;
  if (!before.account && !before.unavailable && !before.sources?.some((s) => s.account)) return triggers;
  return [await restore(tx, before, next)];
}
