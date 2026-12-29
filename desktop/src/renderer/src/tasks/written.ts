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
  readonly tz: string;
  readonly parallel: number;
  readonly full: Task["full"];
  readonly closes: boolean;
  readonly same: boolean;
  readonly action: TaskAction;
}

export const draftOf = ({ name, rule, tz, parallel, full, closes, same, action }: Task): Draft => ({ name, rule, tz, parallel, full, closes, same, action });

/** Where a form keeps its text, its files and what went wrong: under the domain's prefix, so it goes with the domain. */
export const formKey = (domain: string, task?: string): string => scoped(domain, task === undefined ? "task" : `task:${unscoped(task)?.id ?? task}`);

/** What was changed and not saved, by form, while the app runs: only the fields that differ, so the others go on following the automation. */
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

/**
 * The form `key` over `saved`, the automation as it is now (or what a new one starts with). What was changed here lies
 * over it and stays until it is saved or given up; everything else follows `saved`, whoever changes it. `box` changes
 * when the message has to be read again. After a save, `keep` holds what was written until the automation says the same.
 */
export function useWritten(key: string, domain: string, saved: Draft, version: number | undefined) {
  const changes = useChanges((s) => s[key]);
  const files = useSyncExternalStore(watchAttachments, () => attached.get(key)) ?? NONE;
  useState(() => {
    if (!put.has(key)) fill(key, saved.action, domain);
  });
  const [box, setBox] = useState(0);
  const [kept, setKept] = useState<string | null>(null);
  const now = JSON.stringify([version, saved]);
  const picked = filesKey(files) !== filesKey(put.get(key));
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
    changed: kept === null && (picked || (changes !== undefined && Object.keys(changes).length > 0)),
    change: (to: Partial<Draft>) => {
      setKept(null);
      const next = Object.fromEntries(Object.entries({ ...changes, ...to }).filter(([field, value]) => !same(value, saved[field as keyof Draft])));
      setChanges(key, Object.keys(next).length > 0 ? next : undefined);
    },
    files,
    box,
    forget,
    keep: () => setKept(now),
  };
}
