import type { IdleSample, PushTiming } from "./presence";
// The contract between the preload script and the renderer's Electron platform. Only
// src/preload/index.ts implements it and only src/renderer/src/platform/electron.ts reads it;
// everything else in the renderer goes through the Platform interface.

import type { Command } from "./shortcuts";
import type { ZoomMove } from "./zoom";

export type WindowAction = "close" | "minimize" | "zoom";

/**
 * A system notification that was clicked (design/components.md §13): its domain and session, and the card it
 * is about when it is about one (`interaction`; a card settled since is found by its receipt).
 */
export interface NoticeTarget {
  readonly hub_id: string;
  readonly session: string;
  readonly interaction?: string;
  readonly inbox?: boolean;
  readonly approval?: string;
  readonly root_agent?: string;
  /** About an automation's run that no turn told of: its page opens. */
  readonly task?: string;
}

/** A local system notification raised by the sending client when a message definitively failed before bridge acceptance. */
export interface LocalSendNotice {
  readonly id: string;
  readonly hub_id: string;
  readonly session: string;
  readonly title: string;
  readonly device: string;
  readonly agent?: string;
  readonly body: string;
  readonly sound: boolean;
}

/** A domain this app has joined, as the renderer sees it: no credential. */
export interface DomainInfo {
  readonly hub_id: string;
  readonly name: string;
  readonly relay_addr?: string | undefined;
  readonly addrs: readonly string[];
  readonly fingerprint: string;
  readonly signed_in: boolean;
  /** A credential is saved, but this run could not open it (another machine's keychain, a reset one). */
  readonly credential_unreadable: boolean;
}

/** Why the last try to reach a hub failed. */
export type LinkError =
  /** No address answered. */
  | "unreachable"
  /** Something answered with a key that is not the domain's. */
  | "pin_mismatch"
  /** A hub answered that is not this domain's. */
  | "wrong_hub"
  /** The hub answered, but not as the contract says. */
  | "refused";

/** Where a domain's connection is. Each `connected` has a new `link`: a fresh ABP connection, to initialize again. */
export type LinkState =
  | { readonly kind: "closed" }
  | { readonly kind: "connecting" }
  | { readonly kind: "connected"; readonly link: number; readonly addr: string }
  /** Unreachable: tries again at `retry_at` (ms since the epoch). */
  | { readonly kind: "waiting"; readonly retry_at: number; readonly error: LinkError }
  /** “App update required”: the hub takes desktop clients from `min_version`. Not retried; the App has to update. */
  | { readonly kind: "outdated"; readonly min_version: string }
  /** “Hub update required”: the hub (at `hub_version`) speaks no `_cove` version this App does. Retried with backoff. */
  | { readonly kind: "hub_outdated"; readonly hub_version: string; readonly retry_at: number }
  /** The hub refused the credential (`credential_revoked`), or this App holds none. */
  | { readonly kind: "signed_out"; readonly reason: string };

export interface DomainView extends DomainInfo {
  readonly state: LinkState;
}

/** What went wrong: the contract's error name when the hub gave one, else one of the client's own names above. */
export interface HubFailure {
  readonly name: string;
  readonly status?: number;
  readonly data?: Readonly<Record<string, unknown>>;
}

export type HubResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: HubFailure };

/** An uploaded attachment reference returned by POST/PATCH /files/uploads. */
export interface UploadedFile {
  readonly ref: string;
  readonly kind: "image" | "file";
  readonly mime: string;
  readonly size: number;
  readonly name: string;
}

/** An uploaded attachment or the one-use id from the session device's fs/download. */
export interface DownloadInput {
  hub_id: string;
  ref: string;
  source?: "workspace" | undefined;
}

/** A file to hand to this computer: what to download, under which name, how big (for the progress and the check). */
export interface HandOff extends DownloadInput {
  name: string;
  size: number;
  /** Names the transfer for its progress and for cancelling it (`cancelFile`). */
  task?: string | undefined;
}

/** An app on this Mac that takes a file: its bundle path (the id when opening), its name and icon as Launch Services give them. */
export interface AppChoice {
  readonly path: string;
  readonly name: string;
  readonly icon: string | null;
}

/** What this Mac says about a kind of file (design/files.md §8): its kind's name and icon, its default app and the others. */
export interface FileApps {
  readonly kind: string | null;
  readonly icon: string | null;
  readonly default: AppChoice | null;
  readonly others: readonly AppChoice[];
}

/**
 * The most `downloadFile` reads into memory (an attachment drawn in the window); anything bigger goes through
 * `saveFile`, `openFile` or `previewFile`, which stream to disk.
 */
export const MEMORY_DOWNLOAD_BYTES = 64 * 1024 * 1024;

/** Bytes received from the domain. */
export interface DownloadedFile {
  readonly bytes: Uint8Array;
  readonly mime: string;
}

/**
 * The domains and their connections. The main process holds the credentials and the pinned connections;
 * the renderer gets ABP bytes and states, and nothing here can read a credential or turn the pin off.
 */
export interface HubBridge {
  list(): Promise<DomainView[]>;
  /**
   * Joins the domain a pairing link (`cove://connect?…&code=…`) points at (design/modules.md §5): reaches the
   * hub pinned to the link's fingerprint, checks it (GET /auth/info), then trades the one-time code for this
   * client's credential (POST /auth/pair). The credential stays in the main process; the connection opens.
   * A link whose hub is already joined switches to that domain without pairing again. Fails with
   * `link_invalid`, `link_newer` / `client_outdated { min_version }`, `unreachable`, `pin_mismatch` or
   * `wrong_hub` (both “Not this domain”), `setup_not_done`, `hub_outdated { hub_version }`, `code_invalid`,
   * `code_expired`, `rate_limited { retry_after_s }`.
   */
  pair(link: string): Promise<HubResult<{ domain: DomainInfo }>>;
  /** Leaves the domain: revokes this client's credential on the hub when it can reach it, then forgets the domain. */
  leave(hubId: string): Promise<HubResult<{ revoked: boolean }>>;
  /** Uploads an attachment via /files/uploads using the domain's sealed credential and pinned TLS socket. */
  uploadFile(input: { hub_id: string; name: string; mime: string; bytes: Uint8Array }, progress?: (offset: number) => void): Promise<HubResult<UploadedFile>>;
  /**
   * Packs a plugin's folder on this computer and uploads it. The system panel picks the folder; `folder` starts it at one
   * uploaded before, or skips the panel when that was in this run. Null: the panel was cancelled.
   */
  uploadPluginFolder(input: { hub_id: string; folder?: string }): Promise<HubResult<{ readonly ref: string; readonly folder: string } | null>>;
  /** Downloads an attachment via GET /files/{ref} using the domain's sealed credential and pinned TLS socket. */
  downloadFile(input: DownloadInput): Promise<HubResult<DownloadedFile>>;
  /**
   * Saves a copy of an attachment or a staged workspace file where the system save panel says, streamed to disk.
   * Only the main process sees the destination. False: the panel was cancelled.
   */
  saveFile(input: HandOff, progress?: (received: number) => void): Promise<HubResult<boolean>>;
  /** Shows a temporary copy in Quick Look, streamed to disk like a saved one (any size); false when it can't be shown. */
  previewFile(input: HandOff, progress?: (received: number) => void): Promise<HubResult<boolean>>;
  /** The apps this Mac offers for a file of this name (null: none could be asked, or not a Mac). */
  fileApps(name: string): Promise<FileApps | null>;
  /**
   * Hands a private copy to `app` (a path `fileApps` listed) or, null, the default app. False: not opened (a program
   * or script, an app not listed, an HTML file whose warning was declined).
   */
  openFile(input: HandOff & { app: string | null }, progress?: (received: number) => void): Promise<HubResult<boolean>>;
  /** Stops the transfer named `task` (`saveFile`, `openFile`); it then fails. */
  cancelFile(task: string): void;
  /** Keeps a connection to the hub, reconnecting until close. */
  open(hubId: string): void;
  close(hubId: string): void;
  /** ABP bytes for the connection `link`; dropped when that connection is gone. */
  send(hubId: string, link: number, bytes: Uint8Array): void;
  /** New addresses the hub announced (`domain` topic). The fingerprint cannot be changed from here. */
  setAddrs(hubId: string, addrs: string[], relayAddr?: string): void;
  /**
   * Whether the hub has the push module on, as its `_cove/hello.modules` says. On: the main process keeps the
   * domain's GET /notify and shows its notifications, window or not; off: it drops the stream and them.
   */
  setPush(hubId: string, on: boolean, timing: PushTiming): void;
  /** Shows a local send-failure system notification (deduplicated by `notice.id`), never including prompt text. */
  showLocalNotice(notice: LocalSendNotice): void;
  /** Withdraws previously posted local send-failure system notifications by id. */
  withdrawLocalNotices(ids: readonly string[]): void;
  /**
   * The hub said why it is closing the connection `link` (`_cove/connection/closing`, api.md §4.3), which only
   * the renderer's ABP engine can read. `credential_revoked`: the credential is dead, so the main process drops
   * the domain, cache and all, and stops reconnecting (`signed_out` with that reason). `hub_restarting` and
   * reasons it does not know: the usual backoff.
   */
  closing(hubId: string, link: number, reason: string): void;
  /**
   * The renderer cannot use the connection `link`: its ABP byte stream broke, or the handshake on it failed
   * for a reason that may pass. The main process closes it and reconnects after the usual backoff.
   */
  drop(hubId: string, link: number): void;
  /** ABP bytes from the hub, as they came. Returns an unsubscribe function. */
  onFrame(handler: (hubId: string, link: number, bytes: Uint8Array) => void): () => void;
  /** Every change of a connection's state. Returns an unsubscribe function. */
  onState(handler: (hubId: string, state: LinkState) => void): () => void;
}

export type UpdateFailure = "move_to_applications" | "download" | "integrity" | "prepare" | "install";
export type UpdateState = { readonly required: boolean } & (
  | { readonly kind: "none" }
  | { readonly kind: "available"; readonly version: string }
  | { readonly kind: "downloading"; readonly version: string; readonly received: number; readonly total: number }
  | { readonly kind: "preparing" }
  | { readonly kind: "ready"; readonly version: string }
  | { readonly kind: "failed"; readonly reason: UpdateFailure }
);

/** Download progress percentage shared by main-process throttling and the renderer. */
export const updatePercent = (received: number, total: number): number => Math.floor((received * 100) / total);

export interface UpdateBridge {
  /** Subscribe to the current snapshot and changes without triggering a network check. */
  onState(handler: (state: UpdateState) => void): () => void;
  /** Refresh public discovery on the known, pinned routes when About opens. */
  check(): Promise<UpdateState>;
  /** Leaving the pairing version page drops its probe, preserving all paired domains. */
  dismissPairing(): Promise<void>;
  /** The selected domain breaks ties only. The main process chooses the package and address. */
  start(currentHubId?: string): Promise<void>;
  install(): Promise<void>;
}

export interface Bridge {
  /** Node's process.platform: "darwin", "win32", "linux". */
  readonly os: string;
  readonly hub: HubBridge;
  readonly update: UpdateBridge;
  windowAction(action: WindowAction): void;
  moveZoom(move: ZoomMove): void;
  /** Whether the native View menu can return or go forward in this module. */
  setNavigation(back: boolean, forward: boolean): void;
  setLaunchAtLogin(on: boolean): Promise<void>;
  /** cove:// links. Returns an unsubscribe function. */
  onOpenUrl(handler: (url: string) => void): () => void;
  /** A system notification was clicked: open its session. Returns an unsubscribe function. */
  onOpenNotice(handler: (target: NoticeTarget) => void): () => void;
  /** A command chosen in the native menu bar. Returns an unsubscribe function. */
  onCommand(handler: (command: Command) => void): () => void;
  /** Each reading of the computer’s idle time. Returns an unsubscribe function. */
  onIdle(handler: (sample: IdleSample) => void): () => void;
  /**
   * The OS highlight color (macOS: the accent chosen in System Settings → Appearance) as #RRGGBB, or
   * null where the OS gives none. Called once with the current color, then on every change. Returns an
   * unsubscribe function.
   */
  onAccentColor(handler: (color: string | null) => void): () => void;
  /** Where a dropped file is on this computer (Electron's webUtils); "" for one that is not a file on disk. */
  pathForFile(file: File): string;
}

/** IPC channel names, shared by main and preload. */
export const CHANNEL = {
  window: "cove:window",
  zoom: "cove:zoom",
  navigation: "cove:navigation",
  launchAtLogin: "cove:launch-at-login",
  openUrl: "cove:open-url",
  openNotice: "cove:open-notice",
  command: "cove:command",
  idle: "cove:idle",
  accent: "cove:accent",
  accentChanged: "cove:accent-changed",
  updateState: "update:state",
  updateCheck: "update:check",
  updateDismissPairing: "update:dismiss-pairing",
  updateStart: "update:start",
  updateInstall: "update:install",
  hubList: "cove:hub-list",
  hubPair: "cove:hub-pair",
  hubLeave: "cove:hub-leave",
  hubUploadFile: "cove:hub-upload-file",
  hubUploadPluginFolder: "hub:upload-plugin-folder",
  hubUploadProgress: "cove:hub-upload-progress",
  hubSaveFile: "cove:hub-save-file",
  hubPreviewFile: "cove:hub-preview-file",
  hubFileApps: "cove:hub-file-apps",
  hubOpenFile: "cove:hub-open-file",
  hubFileProgress: "cove:hub-file-progress",
  hubFileCancel: "cove:hub-file-cancel",
  hubDownloadFile: "cove:hub-download-file",
  hubOpen: "cove:hub-open",
  hubClose: "cove:hub-close",
  hubSend: "cove:hub-send",
  hubNetwork: "cove:hub-network",
  hubAddrs: "cove:hub-addrs",
  hubPush: "cove:hub-push",
  hubLocalNoticeShow: "cove:hub-local-notice-show",
  hubLocalNoticeWithdraw: "cove:hub-local-notice-withdraw",
  hubClosing: "cove:hub-closing",
  hubDrop: "cove:hub-drop",
  hubFrame: "cove:hub-frame",
  hubState: "cove:hub-state",
} as const;
