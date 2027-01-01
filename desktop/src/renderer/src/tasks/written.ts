import { useEffect, useState, useSyncExternalStore } from "react";
import { create } from "zustand";
import { useOpsState } from "../data/ops-state";
import { scoped, unscoped } from "../data/view";
import { attached, drafts, type Picked, setAttachments, watchAttachments } from "../detail/drafts";
import type { Rule, Task, TaskAction } from "../shared";

/** What an automation's form changes. The text and the files are the box's, kept as any draft's. */
export interface Draft {
  readonly name: string;
  readonly rule: Rule;
  readonly event?: Task["event"];
  readonly tz: string;
  readonly parallel: number;
  readonly full: Task["full"];
  readonly closes: boolean;
  readonly same: boolean;
  readonly quiet: boolean;
  readonly action: TaskAction;
}

export const draftOf = ({ name, rule, event, tz, parallel, full, closes, same, quiet, action }: Task): Draft => ({
  name,
  rule,
  event,
  tz,
  parallel,
  full,
  closes,
  same,
  quiet: quiet === true,
  action,
});

/** Where a form keeps its text, its files and what went wrong: under the domain's prefix, so it goes with the domain. */
export const formKey = (domain: string, task?: string): string => scoped(domain, task === undefined ? "task" : `task:${unscoped(task)?.id ?? task}`);

/** What was changed and not saved, by form, while the app runs: only the fields that differ (what it does is one of them), so the others go on following the automation. */
const useChanges = create<Readonly<Record<string, Partial<Draft>>>>()(() => ({}));

function setChanges(key: string, to: Partial<Draft> | undefined): void {
  useChanges.setState((s) => {
    const { [key]: _was, ...rest } = s;
    return to ? { ...rest, [key]: to } : rest;
  }, true);
}

/** Drops what a new automation was begun with, for one that starts from an example. */
export function dropWritten(key: string): void {
  setChanges(key, undefined);
  put.delete(key);
}

/** The same for a domain that was left, with its boxes (detail/drafts.ts). */
export function dropDomainWritten(hubId: string): void {
  const prefix = scoped(hubId, "");
  for (const key of [...Object.keys(useChanges.getState()), ...put.keys()]) if (key.startsWith(prefix)) dropWritten(key);
}

/** The files each form's box was given: any others were picked or taken out here. */
const put = new Map<string, readonly Picked[]>();
const NONE: readonly Picked[] = [];

/** Which files a box holds, and how each goes. */
const filesKey = (files: readonly Picked[] = NONE) => JSON.stringify(files.map((f) => [f.name, f.size, f.part && "ref" in f.part ? f.part.ref : f.ref, f.asFile === true]));

/** A saved message's files, as the box shows them: they are uploaded already. */
function filesOf(action: TaskAction, hubId: string): Picked[] {
  return action.attachments.map(({ name, ref, as }) => ({
    name,
    // Its size is not kept with the automation.
    size: 0,
    image: as === "image",
    ...(ref !== undefined && { hubId, ref, part: as === "image" ? { type: "image" as const, ref, name, mime: "" } : { type: "attachment" as const, ref, name } }),
  }));
}

function fill(key: string, action: TaskAction, domain: string): void {
  const files = filesOf(action, domain);
  put.set(key, files);
  drafts.set(key, action.prompt);
  setAttachments(key, files);
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The changes that are any: somebody else may have made the same one since. */
function differing(changes: Partial<Draft> | undefined, saved: Draft): Partial<Draft> | undefined {
  const left = Object.entries(changes ?? {}).filter(([field, value]) => !same(value, saved[field as keyof Draft]));
  return left.length > 0 ? Object.fromEntries(left) : undefined;
}

const isPicked = (key: string, files: readonly Picked[]) => put.has(key) && filesKey(files) !== filesKey(put.get(key));

/** Whether an automation's form has something to save. */
export function useUnsaved(task: Task): boolean {
  const key = formKey(task.domain, task.id);
  const changes = useChanges((s) => s[key]);
  const files = useSyncExternalStore(watchAttachments, () => attached.get(key)) ?? NONE;
  return isPicked(key, files) || differing(changes, draftOf(task)) !== undefined;
}

/**
 * The form `key` over `saved`, the automation as it is now (or what a new one starts with). What was changed here lies
 * over it and stays until it is saved or given up; everything else follows `saved`, whoever changes it. `box` changes
 * when the message has to be read again. After a save, `keep` holds what was written until the automation says the same.
 */
export function useWritten(key: string, domain: string, saved: Draft, version: number | undefined) {
  const made = useChanges((s) => s[key]);
  const changes = differing(made, saved);
  const files = useSyncExternalStore(watchAttachments, () => attached.get(key)) ?? NONE;
  useState(() => {
    if (!put.has(key)) fill(key, saved.action, domain);
  });
  const [box, setBox] = useState(0);
  const [kept, setKept] = useState<string | null>(null);
  const now = JSON.stringify([version, saved]);
  const picked = isPicked(key, files);
  const refill = () => {
    const text = drafts.get(key);
    fill(key, saved.action, domain);
    if (text !== saved.action.prompt) setBox((n) => n + 1);
  };
  const forget = () => {
    setChanges(key, undefined);
    useOpsState.getState().clearError(key);
    useOpsState.getState().clearUnknown(key);
    refill();
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the automation itself changed, or was just saved
  useEffect(() => {
    if (kept !== null && kept !== now) {
      setKept(null);
      forget();
    } else if (!changes && !picked) refill();
  }, [now, kept]);
  return {
    draft: changes ? { ...saved, ...changes } : saved,
    changed: kept === null && (picked || changes !== undefined),
    change: (to: Partial<Draft>) => {
      if (to.action && to.action.prompt !== (drafts.get(key) ?? "")) {
        drafts.set(key, to.action.prompt);
        setBox((n) => n + 1);
      }
      setKept(null);
      setChanges(key, differing({ ...changes, ...to }, saved));
    },
    files,
    box,
    forget,
    keep: () => setKept(now),
  };
}
