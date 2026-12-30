import { PushTimingSchema } from "../shared/presence";
// The hub's half of the preload allowlist (shared/bridge.ts HubBridge): every channel the window may use to
// reach a hub, each input parsed before it is used, each sender checked to be the app's own page. What goes
// back is DomainView, HubResult, LinkState and ABP bytes; none of them can hold a credential.

import { PLUGIN_FOLDER_TOO_LARGE, packPluginFolder } from "@cove/backend/plugin-folder";
import * as z from "zod";
import { CHANNEL, type FileApps, type HubResult } from "../shared/bridge";
import type { Hub } from "./hub";
import type { AppUpdater } from "./update";

/** The part of Electron's ipcMain used here, so tests can stand in for it. */
export interface IpcHost {
  handle(channel: string, listener: (event: IpcEvent, ...args: unknown[]) => unknown): void;
  on(channel: string, listener: (event: IpcEvent, ...args: unknown[]) => void): void;
}

export interface IpcEvent {
  readonly senderFrame?: { readonly url: string; readonly parent?: object | null; readonly detached?: boolean; send?(channel: string, ...args: unknown[]): void } | null;
}

function fromApp(event: IpcEvent, trusted: (url: string) => boolean): boolean {
  const frame = event.senderFrame;
  return !!frame && !frame.detached && !frame.parent && trusted(frame.url);
}

const HubId = z.string().min(1).max(200);
const Addrs = z.array(z.string().max(300)).min(1).max(32);
const NameSchema = z.string().min(1).max(255);
const UploadSchema = z.object({ hub_id: HubId, upload_id: z.uuid().optional(), name: NameSchema, mime: z.string().min(1).max(200), bytes: z.instanceof(Uint8Array) });
const PluginFolderSchema = z.object({ hub_id: HubId, folder: z.string().min(1).max(4096).optional() });
const DownloadSchema = z.object({
  hub_id: HubId,
  ref: z
    .string()
    .min(1)
    .max(200)
    .refine((ref) => ref !== "." && ref !== ".."),
  source: z.literal("workspace").optional(),
});
const SaveSchema = DownloadSchema.extend({
  name: NameSchema.regex(/^[^/\\\0]+$/).refine((s) => s !== "." && s !== ".."),
  size: z.int().nonnegative(),
  task: z.uuid().optional(),
});
const OpenSchema = SaveSchema.extend({ app: z.string().min(1).max(4096).nullable() });
const SendSchema = z.tuple([HubId, z.int().positive(), z.instanceof(Uint8Array)]);
const AddrsSchema = z.tuple([HubId, Addrs, z.boolean().optional()]);
const PushSchema = z.tuple([HubId, z.boolean(), PushTimingSchema]);
const LocalNoticeSchema = z.object({
  id: z.string().min(1).max(300),
  hub_id: HubId,
  session: z.string().min(1).max(200),
  title: z.string().max(300),
  device: z.string().max(200),
  agent: z.string().max(100).optional(),
  body: z.string().min(1).max(500),
  sound: z.boolean(),
});
const LocalWithdrawSchema = z.array(z.string().min(1).max(300)).max(200);
const ClosingSchema = z.tuple([HubId, z.int().positive(), z.string().min(1).max(100)]);
const DropSchema = z.tuple([HubId, z.int().positive()]);

/** The hub channels the window may invoke or send on; anything else from it reaches no hub. */
export const HUB_CHANNELS = [
  CHANNEL.hubList,
  CHANNEL.hubPair,
  CHANNEL.hubLeave,
  CHANNEL.hubUploadFile,
  CHANNEL.hubUploadPluginFolder,
  CHANNEL.hubDownloadFile,
  CHANNEL.hubPreviewFile,
  CHANNEL.hubSaveFile,
  CHANNEL.hubFileApps,
  CHANNEL.hubOpenFile,
  CHANNEL.hubFileCancel,
  CHANNEL.hubOpen,
  CHANNEL.hubClose,
  CHANNEL.hubSend,
  CHANNEL.hubNetwork,
  CHANNEL.hubAddrs,
  CHANNEL.hubPush,
  CHANNEL.hubLocalNoticeShow,
  CHANNEL.hubLocalNoticeWithdraw,
  CHANNEL.hubClosing,
  CHANNEL.hubDrop,
] as const;

const badInput: HubResult<never> = { ok: false, error: { name: "bad_input" } };

/** Opening a file in another app on this computer (open-with.ts); absent where there is no such thing. */
export interface Opening {
  apps(name: string): Promise<FileApps | null>;
  /** Saves a copy with `write` and opens it unless it is no longer `wanted`; false when the file or the app is not allowed. */
  open(name: string, app: string | null, write: (path: string) => Promise<void>, wanted: () => boolean): Promise<boolean>;
  /** Asks before an HTML or SVG file goes to another app: only it is copied, and its scripts may run there (files.md §8). */
  confirmPage(name: string): Promise<boolean>;
}

/** Progress at most every 1% (and every 256 KiB at least), so a large file doesn't flood the window. */
function throttled(size: number, send: (received: number) => void) {
  // An unknown size (0) still reports every 256 KiB.
  const total = size || Number.POSITIVE_INFINITY;
  const step = Math.max(Number.isFinite(total) ? Math.floor(total / 100) : 0, 256 * 1024);
  let last = 0;
  return (received: number) => {
    if (received - last < step && received < total) return;
    last = received;
    send(received);
  };
}

type Invoke = <T>(channel: string, run: (args: unknown[], event: IpcEvent) => T) => void;
type Post = (channel: string, run: (args: unknown[]) => void) => void;

/** What the file channels need from the computer: Quick Look, the save panel, and opening in other apps (on a Mac). */
export interface FileHost {
  /** Shows a temporary copy that `write` streams to disk, unless it is no longer `wanted` by then. */
  preview: (name: string, write: (path: string) => Promise<void>, wanted: () => boolean) => Promise<boolean>;
  chooseFile: (name: string) => Promise<string | undefined>;
  opening?: Opening | undefined;
  chooseFolder: (start: string | undefined) => Promise<string | undefined>;
}

/** Quick Look, saving a copy, the apps for a file and opening it in one: each from a download the main process makes. */
function handleFileIpc(invoke: Invoke, post: Post, hub: Hub, files: FileHost): void {
  // Transfers that can be stopped, by the task the window named them with. A stop can arrive before its transfer
  // does (while the copy is staged, while a warning is open): it is kept, and the transfer starts stopped.
  const tasks = new Map<string, AbortController>();
  const stoppedEarly = new Set<string>();
  const begin = (task: string | undefined) => {
    const stop = new AbortController();
    if (task) {
      tasks.set(task, stop);
      if (stoppedEarly.delete(task)) stop.abort();
    }
    return stop;
  };
  const end = (task: string | undefined) => task && tasks.delete(task);
  const transfer = async (input: z.infer<typeof SaveSchema>, path: string, event: IpcEvent, stop: AbortController, keep = false): Promise<HubResult<true>> => {
    const { name: _, size, task, ...from } = input;
    const frame = event.senderFrame;
    const progress = task ? throttled(size, (received) => frame && !frame.detached && frame.send?.(CHANNEL.hubFileProgress, task, received)) : undefined;
    if (stop.signal.aborted) return { ok: false, error: { name: "cancelled" } };
    const result = await hub.downloadFile(from, { path, size, progress, signal: stop.signal, keep });
    if (stop.signal.aborted) return { ok: false, error: { name: "cancelled" } };
    return result.ok ? { ok: true, value: true } : result;
  };
  /** A copy written by `write` for `hand` (Quick Look, another app): false when stopped, declined or not allowed. */
  const handOver = async (
    input: z.infer<typeof SaveSchema>,
    event: IpcEvent,
    keep: boolean,
    hand: (write: (path: string) => Promise<void>, wanted: () => boolean) => Promise<boolean>,
  ): Promise<HubResult<boolean>> => {
    const stop = begin(input.task);
    let failed: HubResult<never> | undefined;
    try {
      const done = await hand(
        async (path) => {
          const result = await transfer(input, path, event, stop, keep);
          if (!result.ok) {
            failed = result;
            throw new Error(result.error.name);
          }
        },
        () => !stop.signal.aborted,
      );
      return { ok: true, value: done && !stop.signal.aborted };
    } catch {
      if (stop.signal.aborted) return { ok: true, value: false };
      return failed ?? { ok: false, error: { name: "attachment_unavailable" } };
    } finally {
      end(input.task);
    }
  };
  invoke(CHANNEL.hubSaveFile, async ([input], event): Promise<HubResult<boolean>> => {
    const p = SaveSchema.safeParse(input);
    if (!p.success) return badInput;
    const path = await files.chooseFile(p.data.name);
    if (!path) return { ok: true, value: false };
    const stop = begin(p.data.task);
    try {
      const result = await transfer(p.data, path, event, stop);
      return stop.signal.aborted ? { ok: true, value: false } : result;
    } finally {
      end(p.data.task);
    }
  });
  invoke(CHANNEL.hubFileApps, async ([name]) => {
    const p = NameSchema.safeParse(name);
    return p.success && files.opening ? files.opening.apps(p.data) : null;
  });
  invoke(CHANNEL.hubOpenFile, async ([input], event): Promise<HubResult<boolean>> => {
    const p = OpenSchema.safeParse(input);
    if (!p.success) return badInput;
    const opening = files.opening;
    if (!opening) return { ok: true, value: false };
    const { app, ...file } = p.data;
    // A page or an SVG may run scripts in the app that opens it: only after the warning (design/files.md §8).
    if (/\.(x?html?|svg)$/i.test(file.name) && !(await opening.confirmPage(file.name))) return { ok: true, value: false };
    return handOver(file, event, true, (write, wanted) => opening.open(file.name, app, write, wanted));
  });
  invoke(CHANNEL.hubPreviewFile, async ([input], event): Promise<HubResult<boolean>> => {
    const p = SaveSchema.safeParse(input);
    if (!p.success) return badInput;
    return handOver(p.data, event, false, (write, wanted) => files.preview(p.data.name, write, wanted));
  });
  post(CHANNEL.hubFileCancel, ([task]) => {
    const p = z.uuid().safeParse(task);
    if (!p.success) return;
    const stop = tasks.get(p.data);
    if (stop) return stop.abort();
    // Kept for a transfer still on its way; the oldest are forgotten first.
    stoppedEarly.add(p.data);
    if (stoppedEarly.size > 64) stoppedEarly.delete(stoppedEarly.values().next().value ?? "");
  });
}

/**
 * Registers the hub channels. `trusted` decides from the sending frame's URL whether it is the app's own
 * page; anything else (a page the window was led to, a frame inside it) gets nothing.
 */
export function handleHubIpc(ipc: IpcHost, hub: Hub, trusted: (url: string) => boolean, files: FileHost): void {
  const invoke: Invoke = (channel, run) =>
    ipc.handle(channel, (event, ...args) => {
      if (!fromApp(event, trusted)) throw new Error("refused: not the app's page");
      return run(args, event);
    });
  const post: Post = (channel, run) =>
    ipc.on(channel, (event, ...args) => {
      if (fromApp(event, trusted)) run(args);
    });
  handleFileIpc(invoke, post, hub, files);

  invoke(CHANNEL.hubList, () => hub.list());
  invoke(CHANNEL.hubPair, ([input]) => {
    const p = z.string().min(1).max(4096).safeParse(input);
    return p.success ? hub.pair(p.data) : badInput;
  });
  invoke(CHANNEL.hubLeave, ([hubId]) => {
    const p = HubId.safeParse(hubId);
    return p.success ? hub.leave(p.data) : badInput;
  });
  invoke(CHANNEL.hubUploadFile, ([input], event) => {
    const p = UploadSchema.safeParse(input);
    if (!p.success) return badInput;
    const { upload_id, ...file } = p.data;
    const frame = event.senderFrame;
    return hub.uploadFile(file, (offset) => {
      if (upload_id && frame && !frame.detached) frame.send?.(CHANNEL.hubUploadProgress, upload_id, offset);
    });
  });
  // Only a folder the person picked in the system panel is read; in the same run it is read again without asking.
  const picked = new Set<string>();
  invoke(CHANNEL.hubUploadPluginFolder, async ([input]): Promise<HubResult<{ ref: string; folder: string } | null>> => {
    const p = PluginFolderSchema.safeParse(input);
    if (!p.success) return badInput;
    const known = p.data.folder;
    const folder = known !== undefined && picked.has(known) ? known : await files.chooseFolder(known);
    if (folder === undefined) return { ok: true, value: null };
    picked.add(folder);
    const packed = await packPluginFolder(folder).catch((error: unknown) => (error instanceof Error && error.message === PLUGIN_FOLDER_TOO_LARGE ? "attachment_too_large" : "folder_unreadable"));
    if (typeof packed === "string") return { ok: false, error: { name: packed } };
    const done = await hub.uploadFile({ hub_id: p.data.hub_id, name: "plugin.tar.gz", mime: "application/gzip", bytes: packed });
    return done.ok ? { ok: true, value: { ref: done.value.ref, folder } } : done;
  });
  invoke(CHANNEL.hubDownloadFile, ([input]) => {
    const p = DownloadSchema.safeParse(input);
    return p.success ? hub.downloadFile(p.data) : badInput;
  });
  post(CHANNEL.hubOpen, ([hubId]) => {
    const p = HubId.safeParse(hubId);
    if (p.success) hub.open(p.data);
  });
  post(CHANNEL.hubClose, ([hubId]) => {
    const p = HubId.safeParse(hubId);
    if (p.success) hub.close(p.data);
  });
  post(CHANNEL.hubSend, (args) => {
    const p = SendSchema.safeParse(args);
    if (p.success) hub.send(...p.data);
  });
  post(CHANNEL.hubNetwork, () => hub.retryAll());
  post(CHANNEL.hubAddrs, (args) => {
    const p = AddrsSchema.safeParse(args);
    if (p.success) hub.setAddrs(...p.data);
  });
  post(CHANNEL.hubPush, (args) => {
    const p = PushSchema.safeParse(args);
    if (p.success) hub.setPush(...p.data);
  });
  post(CHANNEL.hubLocalNoticeShow, ([notice]) => {
    const p = LocalNoticeSchema.safeParse(notice);
    if (p.success) {
      const { agent, ...rest } = p.data;
      hub.showLocalNotice(agent !== undefined ? { ...rest, agent } : rest);
    }
  });
  post(CHANNEL.hubLocalNoticeWithdraw, ([ids]) => {
    const p = LocalWithdrawSchema.safeParse(ids);
    if (p.success) hub.withdrawLocalNotices(p.data);
  });
  post(CHANNEL.hubClosing, (args) => {
    const p = ClosingSchema.safeParse(args);
    if (p.success) hub.closing(...p.data);
  });
  post(CHANNEL.hubDrop, (args) => {
    const p = DropSchema.safeParse(args);
    if (p.success) hub.drop(...p.data);
  });
}

export const UPDATE_CHANNELS = [CHANNEL.updateState, CHANNEL.updateCheck, CHANNEL.updateStart, CHANNEL.updateInstall, CHANNEL.updateDismissPairing] as const;

export function handleUpdateIpc(ipc: IpcHost, updates: Pick<AppUpdater, "state" | "check" | "start" | "install" | "dismissPairing">, trusted: (url: string) => boolean): void {
  const empty = z.tuple([]);
  const start = z.union([empty, z.tuple([HubId])]);
  for (const channel of UPDATE_CHANNELS) {
    ipc.handle(channel, (event, ...args) => {
      if (!fromApp(event, trusted)) throw new Error("refused: not the app's page");
      const parsed = (channel === CHANNEL.updateStart ? start : empty).safeParse(args);
      if (!parsed.success) return badInput;
      switch (channel) {
        case CHANNEL.updateState:
          return updates.state;
        case CHANNEL.updateCheck:
          return updates.check();
        case CHANNEL.updateStart:
          return updates.start(parsed.data[0]);
        case CHANNEL.updateInstall:
          return updates.install();
        case CHANNEL.updateDismissPairing:
          return updates.dismissPairing();
      }
    });
  }
}
