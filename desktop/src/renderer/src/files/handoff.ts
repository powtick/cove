import { useEffect, useState, useSyncExternalStore } from "react";
import type { FileApps, HandOff } from "../../../shared/bridge";
import { runDetached } from "../../../shared/detached";
import { bridge } from "../platform/electron";
import { extensionOf } from "../shared";

/*
 * Handing a file to this computer (design/files.md §8): Quick Look, another app, a saved copy. The main process does
 * each from the hub copy it downloads itself; this side only names the copy (`HandOff`) and shows the progress.
 */

/** A file the open actions work on: its name and size, and the hub copy to hand over (null: there is none). */
export interface HandOffTarget {
  /** Which file this is, for the progress of a transfer started from another place showing the same file. */
  key: string;
  name: string;
  size: number;
  stage: () => Promise<HandOff | null>;
}

const asked = new Map<string, Promise<FileApps | null>>();
if (typeof window !== "undefined") window.addEventListener("focus", () => asked.clear());

/** The apps this Mac offers for files like `name`, asked once per extension while the window stays in front. */
function appsFor(name: string): Promise<FileApps | null> {
  const hub = bridge()?.hub;
  if (!hub) return Promise.resolve(null);
  const key = extensionOf(name) ?? "";
  let got = asked.get(key);
  if (!got) {
    got = hub.fileApps(name).catch(() => null);
    asked.set(key, got);
  }
  return got;
}

/** `undefined` while asking; null where no app can be asked (not a Mac, the samples). */
export function useFileApps(name: string): FileApps | null | undefined {
  const [apps, setApps] = useState<{ name: string; apps: FileApps | null } | undefined>();
  useEffect(() => {
    let alive = true;
    runDetached(
      "files.apps",
      appsFor(name).then((got) => alive && setApps({ name, apps: got })),
    );
    return () => {
      alive = false;
    };
  }, [name]);
  return apps?.name === name ? apps.apps : undefined;
}

/** Quick Look is the Mac's; elsewhere the eye isn't shown. The samples show it and record what would be sent. */
export const canQuickLook = () => {
  const b = bridge();
  return !b || b.os === "darwin";
};

/** A copy on its way to this computer: Quick Look, another app, or a saved copy. */
export type Transfer = { kind: "look" | "open" | "save"; task: string; key: string; received: number; size: number; cancelled: boolean };

/*
 * Transfers live here, not in the buttons that started them: a button that scrolled away or a panel that closed
 * still shows nothing wrong when it comes back, Esc stops the latest one wherever the focus is, and a transfer
 * stopped while its copy was still being staged or downloaded never opens.
 */
const transfers = new Map<string, Transfer>();
const listeners = new Set<() => void>();
let snapshot: readonly Transfer[] = [];
const changed = () => {
  snapshot = [...transfers.values()];
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** The transfer under way for `key` (a file), or null. */
export function useTransfer(key: string): Transfer | null {
  const all = useSyncExternalStore(subscribe, () => snapshot);
  return all.find((t) => t.key === key && !t.cancelled) ?? null;
}

/** Stops `task`: the main process aborts its download and hands nothing over. */
export function cancelHandOff(task: string) {
  const transfer = transfers.get(task);
  if (!transfer || transfer.cancelled) return;
  transfers.set(task, { ...transfer, cancelled: true });
  changed();
  bridge()?.hub.cancelFile(task);
}

/** Esc stops the latest transfer, wherever the focus went (not while typing, and not an Esc something else took). */
if (typeof window !== "undefined")
  window.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || e.defaultPrevented || !transfers.size) return;
    // An open dialog or menu takes its own Esc; typing keeps it too.
    if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"], [data-confirm]')) return;
    const field = e.target instanceof HTMLElement && (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName));
    const latest = [...transfers.values()].reverse().find((t) => !t.cancelled);
    if (field || !latest) return;
    // Taken: nothing further out (an enlarged panel, Back) answers the same Esc.
    e.preventDefault();
    cancelHandOff(latest.task);
  });

/**
 * Hands a copy over: Quick Look, `app` (null: the default app) or a saved copy, reporting the bytes as they arrive.
 * True when done, declined (a cancelled save panel, a declined warning) or stopped; false when it failed.
 */
export async function handOff(kind: Transfer["kind"], target: HandOffTarget, app: string | null = null): Promise<boolean> {
  const task = crypto.randomUUID();
  transfers.set(task, { kind, task, key: target.key, received: 0, size: target.size, cancelled: false });
  changed();
  const stopped = () => transfers.get(task)?.cancelled !== false;
  const progress = (received: number) => {
    const transfer = transfers.get(task);
    if (!transfer || transfer.cancelled) return;
    transfers.set(task, { ...transfer, received });
    changed();
  };
  try {
    const staged = await target.stage();
    const hub = bridge()?.hub;
    // The samples have no hub: nothing to hand over, nothing failed. A file with no copy to stage did fail.
    if (!hub) return true;
    if (!staged) return false;
    if (stopped()) return true;
    // The staged size is the real one (a message may not have said, a text page counts lines): progress goes by it.
    const transfer = transfers.get(task);
    if (transfer && staged.size > 0) {
      transfers.set(task, { ...transfer, size: staged.size });
      changed();
    }
    const input = { ...staged, task };
    const result = kind === "look" ? await hub.previewFile(input, progress) : kind === "open" ? await hub.openFile({ ...input, app }, progress) : await hub.saveFile(input, progress);
    return result.ok || stopped();
  } finally {
    transfers.delete(task);
    changed();
  }
}
