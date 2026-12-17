import { useEffect, useState } from "react";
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

export async function quickLook(target: HandOffTarget): Promise<boolean> {
  const staged = await target.stage();
  const hub = bridge()?.hub;
  if (!staged || !hub) return !hub;
  const { hub_id, ref, source, name } = staged;
  const result = await hub.previewFile({ hub_id, ref, source, name });
  return result.ok && result.value;
}

export type Transfer = { kind: "open" | "save"; task: string; received: number };

/**
 * Opens a copy in `app` (null: the default app) or saves one, reporting the bytes as they arrive. True when done or
 * declined (a cancelled save panel, a declined warning); false when it failed.
 */
export async function handOff(kind: Transfer["kind"], target: HandOffTarget, app: string | null, task: string, progress: (received: number) => void): Promise<boolean> {
  const staged = await target.stage();
  const hub = bridge()?.hub;
  if (!staged || !hub) return !hub;
  const input = { ...staged, task };
  const result = kind === "open" ? await hub.openFile({ ...input, app }, progress) : await hub.saveFile(input, progress);
  return result.ok;
}

export function cancelHandOff(task: string) {
  bridge()?.hub.cancelFile(task);
}
