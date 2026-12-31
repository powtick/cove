import { contextBridge, type IpcRendererEvent, ipcRenderer, webUtils } from "electron";
import { type Bridge, CHANNEL, type HubBridge, type LinkState, type NoticeTarget, type UpdateState } from "../shared/bridge";
import { runDetached } from "../shared/detached";
import type { IdleSample } from "../shared/presence";

/** A transfer with its progress: the main process names it by `task` in each progress message. */
async function withProgress<T>(channel: string, input: { task?: string | undefined }, progress?: (received: number) => void): Promise<T> {
  const task = input.task;
  if (!progress || !task) return ipcRenderer.invoke(channel, input);
  const listener = (_event: IpcRendererEvent, id: string, received: number) => {
    if (id === task) progress(received);
  };
  ipcRenderer.on(CHANNEL.hubFileProgress, listener);
  try {
    return await ipcRenderer.invoke(channel, input);
  } finally {
    ipcRenderer.off(CHANNEL.hubFileProgress, listener);
  }
}

// Wake the route checks immediately on a Chromium network change. The timer also covers unreported changes.
const changed = () => ipcRenderer.send(CHANNEL.hubNetwork);
(globalThis as typeof globalThis & EventTarget).addEventListener("online", changed);
(navigator as Navigator & { connection?: EventTarget }).connection?.addEventListener("change", changed);

// The domains and their connections. Credentials stay in the main process; nothing here reads one.
const hub: HubBridge = {
  list: () => ipcRenderer.invoke(CHANNEL.hubList),
  pair: (link) => ipcRenderer.invoke(CHANNEL.hubPair, link),
  leave: (hubId) => ipcRenderer.invoke(CHANNEL.hubLeave, hubId),
  uploadFile: async (input, progress) => {
    if (!progress) return ipcRenderer.invoke(CHANNEL.hubUploadFile, input);
    const uploadId = crypto.randomUUID();
    const listener = (_event: IpcRendererEvent, id: string, offset: number) => {
      if (id === uploadId) progress(offset);
    };
    ipcRenderer.on(CHANNEL.hubUploadProgress, listener);
    try {
      return await ipcRenderer.invoke(CHANNEL.hubUploadFile, { ...input, upload_id: uploadId });
    } finally {
      ipcRenderer.off(CHANNEL.hubUploadProgress, listener);
    }
  },
  uploadPluginFolder: (input) => ipcRenderer.invoke(CHANNEL.hubUploadPluginFolder, input),
  saveFile: (input, progress) => withProgress(CHANNEL.hubSaveFile, input, progress),
  previewFile: (input, progress) => withProgress(CHANNEL.hubPreviewFile, input, progress),
  fileApps: (name) => ipcRenderer.invoke(CHANNEL.hubFileApps, name),
  openFile: (input, progress) => withProgress(CHANNEL.hubOpenFile, input, progress),
  cancelFile: (task) => ipcRenderer.send(CHANNEL.hubFileCancel, task),
  downloadFile: (input) => ipcRenderer.invoke(CHANNEL.hubDownloadFile, input),
  open: (hubId) => ipcRenderer.send(CHANNEL.hubOpen, hubId),
  close: (hubId) => ipcRenderer.send(CHANNEL.hubClose, hubId),
  send: (hubId, link, bytes) => ipcRenderer.send(CHANNEL.hubSend, hubId, link, bytes),
  setAddrs: (hubId, addrs, relayAddr) => ipcRenderer.send(CHANNEL.hubAddrs, hubId, addrs, relayAddr),
  setPush: (hubId, on, timing) => ipcRenderer.send(CHANNEL.hubPush, hubId, on, timing),
  showLocalNotice: (notice) => ipcRenderer.send(CHANNEL.hubLocalNoticeShow, notice),
  withdrawLocalNotices: (ids) => ipcRenderer.send(CHANNEL.hubLocalNoticeWithdraw, ids),
  closing: (hubId, link, reason) => ipcRenderer.send(CHANNEL.hubClosing, hubId, link, reason),
  drop: (hubId, link) => ipcRenderer.send(CHANNEL.hubDrop, hubId, link),
  onFrame: (handler) => {
    const listener = (_event: IpcRendererEvent, hubId: string, link: number, bytes: Uint8Array) => handler(hubId, link, bytes);
    ipcRenderer.on(CHANNEL.hubFrame, listener);
    return () => ipcRenderer.off(CHANNEL.hubFrame, listener);
  },
  onState: (handler) => {
    const listener = (_event: IpcRendererEvent, hubId: string, state: LinkState) => handler(hubId, state);
    ipcRenderer.on(CHANNEL.hubState, listener);
    return () => ipcRenderer.off(CHANNEL.hubState, listener);
  },
};

// The only host capabilities the renderer gets. Its presence tells the renderer it runs inside Electron.
const bridge: Bridge = {
  os: process.platform,
  hub,
  update: {
    onState: (handler) => {
      let initial = true;
      const listener = (_event: IpcRendererEvent, state: UpdateState) => {
        initial = false;
        handler(state);
      };
      ipcRenderer.on(CHANNEL.updateState, listener);
      runDetached(
        "update_state",
        ipcRenderer.invoke(CHANNEL.updateState).then((state: UpdateState) => {
          if (initial) handler(state);
        }),
      );
      return () => {
        initial = false;
        ipcRenderer.off(CHANNEL.updateState, listener);
      };
    },
    check: () => ipcRenderer.invoke(CHANNEL.updateCheck),
    dismissPairing: () => ipcRenderer.invoke(CHANNEL.updateDismissPairing),
    start: (hubId) => (hubId === undefined ? ipcRenderer.invoke(CHANNEL.updateStart) : ipcRenderer.invoke(CHANNEL.updateStart, hubId)),
    install: () => ipcRenderer.invoke(CHANNEL.updateInstall),
  },
  windowAction: (action) => ipcRenderer.send(CHANNEL.window, action),
  moveZoom: (move) => ipcRenderer.send(CHANNEL.zoom, move),
  setNavigation: (back, forward) => ipcRenderer.send(CHANNEL.navigation, back, forward),
  setLaunchAtLogin: (on) => ipcRenderer.invoke(CHANNEL.launchAtLogin, on),
  onOpenUrl: (handler) => {
    const listener = (_event: IpcRendererEvent, url: string) => handler(url);
    ipcRenderer.on(CHANNEL.openUrl, listener);
    return () => ipcRenderer.off(CHANNEL.openUrl, listener);
  },
  onOpenNotice: (handler) => {
    const listener = (_event: IpcRendererEvent, target: NoticeTarget) => handler(target);
    ipcRenderer.on(CHANNEL.openNotice, listener);
    return () => ipcRenderer.off(CHANNEL.openNotice, listener);
  },
  onCommand: (handler) => {
    const listener = (_event: IpcRendererEvent, command: Parameters<typeof handler>[0]) => handler(command);
    ipcRenderer.on(CHANNEL.command, listener);
    return () => ipcRenderer.off(CHANNEL.command, listener);
  },
  onIdle: (handler) => {
    const listener = (_event: IpcRendererEvent, sample: IdleSample) => handler(sample);
    ipcRenderer.on(CHANNEL.idle, listener);
    return () => ipcRenderer.off(CHANNEL.idle, listener);
  },
  onAccentColor: (handler) => {
    const listener = (_event: IpcRendererEvent, color: string | null) => handler(color);
    ipcRenderer.on(CHANNEL.accentChanged, listener);
    runDetached(
      "accent_color",
      ipcRenderer.invoke(CHANNEL.accent).then((color: string | null) => handler(color)),
    );
    return () => ipcRenderer.off(CHANNEL.accentChanged, listener);
  },
  pathForFile: (file) => webUtils.getPathForFile(file),
};

if (process.isMainFrame) contextBridge.exposeInMainWorld("cove", bridge);
