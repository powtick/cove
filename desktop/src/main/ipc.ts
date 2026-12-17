import { PushTimingSchema } from "../shared/presence";
// The hub's half of the preload allowlist (shared/bridge.ts HubBridge): every channel the window may use to
// reach a hub, each input parsed before it is used, each sender checked to be the app's own page. What goes
// back is DomainView, HubResult, LinkState and ABP bytes; none of them can hold a credential.

import * as z from "zod";
import { CHANNEL, type HubResult } from "../shared/bridge";
import type { Hub } from "./hub";
import type { AppUpdater } from "./update";

/** The part of Electron's ipcMain used here, so tests can stand in for it. */
export interface IpcHost {
  handle(channel: string, listener: (event: IpcEvent, ...args: unknown[]) => unknown): void;
  on(channel: string, listener: (event: IpcEvent, ...args: unknown[]) => void): void;
}

export interface IpcEvent {
  readonly senderFrame?: { readonly url: string; readonly detached?: boolean; send?(channel: string, ...args: unknown[]): void } | null;
}

function fromApp(event: IpcEvent, trusted: (url: string) => boolean): boolean {
  const frame = event.senderFrame;
  return !!frame && !frame.detached && trusted(frame.url);
}

const HubId = z.string().min(1).max(200);
const Addrs = z.array(z.string().max(300)).min(1).max(32);
const NameSchema = z.string().min(1).max(255);
const UploadSchema = z.object({ hub_id: HubId, upload_id: z.uuid().optional(), name: NameSchema, mime: z.string().min(1).max(200), bytes: z.instanceof(Uint8Array) });
const DownloadSchema = z.object({
  hub_id: HubId,
  ref: z
    .string()
    .min(1)
    .max(200)
    .refine((ref) => ref !== "." && ref !== ".."),
  source: z.literal("workspace").optional(),
});
const PreviewSchema = DownloadSchema.extend({ name: NameSchema });
const SaveSchema = DownloadSchema.pick({ hub_id: true, ref: true }).extend({
  name: NameSchema.regex(/^[^/\\\0]+$/).refine((s) => s !== "." && s !== ".."),
  size: z.int().nonnegative(),
});
const SendSchema = z.tuple([HubId, z.int().positive(), z.instanceof(Uint8Array)]);
const AddrsSchema = z.tuple([HubId, Addrs]);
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
  CHANNEL.hubDownloadFile,
  CHANNEL.hubPreviewFile,
  CHANNEL.hubSaveWorkspaceFile,
  CHANNEL.hubOpen,
  CHANNEL.hubClose,
  CHANNEL.hubSend,
  CHANNEL.hubAddrs,
  CHANNEL.hubPush,
  CHANNEL.hubLocalNoticeShow,
  CHANNEL.hubLocalNoticeWithdraw,
  CHANNEL.hubClosing,
  CHANNEL.hubDrop,
] as const;

const badInput: HubResult<never> = { ok: false, error: { name: "bad_input" } };

/**
 * Registers the hub channels. `trusted` decides from the sending frame's URL whether it is the app's own
 * page; anything else (a page the window was led to, a frame inside it) gets nothing.
 */
export function handleHubIpc(
  ipc: IpcHost,
  hub: Hub,
  trusted: (url: string) => boolean,
  preview: (name: string, bytes: Uint8Array) => Promise<boolean>,
  chooseFile: (name: string) => Promise<string | undefined>,
): void {
  const invoke = <T>(channel: string, run: (args: unknown[], event: IpcEvent) => T) =>
    ipc.handle(channel, (event, ...args) => {
      if (!fromApp(event, trusted)) throw new Error("refused: not the app's page");
      return run(args, event);
    });
  const post = (channel: string, run: (args: unknown[]) => void) =>
    ipc.on(channel, (event, ...args) => {
      if (fromApp(event, trusted)) run(args);
    });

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
  invoke(CHANNEL.hubDownloadFile, ([input]) => {
    const p = DownloadSchema.safeParse(input);
    return p.success ? hub.downloadFile(p.data) : badInput;
  });
  invoke(CHANNEL.hubSaveWorkspaceFile, async ([input]): Promise<HubResult<boolean>> => {
    const p = SaveSchema.safeParse(input);
    if (!p.success) return badInput;
    const { name, size, hub_id, ref } = p.data;
    const path = await chooseFile(name);
    if (!path) return { ok: true, value: false };
    const result = await hub.downloadFile({ hub_id, ref, source: "workspace" }, { path, size });
    return result.ok ? { ok: true, value: true } : result;
  });
  invoke(CHANNEL.hubPreviewFile, async ([input]): Promise<HubResult<boolean>> => {
    const p = PreviewSchema.safeParse(input);
    if (!p.success) return badInput;
    const result = await hub.downloadFile(p.data);
    if (!result.ok) return result;
    try {
      return { ok: true, value: await preview(p.data.name, result.value.bytes) };
    } catch {
      return { ok: false, error: { name: "attachment_unavailable" } };
    }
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
