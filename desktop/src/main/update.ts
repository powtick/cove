import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { access, mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { DESKTOP_ZIP, releaseUrlPath } from "@cove/backend/ops";
import type { AutoUpdater } from "electron";
import { type UpdateFailure, type UpdateState, updatePercent } from "../shared/bridge";
import { reportDetached } from "../shared/detached";
import { type Clock, compatibility } from "./connection";
import { saveDownload } from "./files";
import { type AuthInfo, authInfo, HubResponseError, type HubTarget, hubRequest } from "./http";
import { openUpdateFeed } from "./update-feed";
import { afterDownload, type Offer, selectUpdate, type UpdateSource, type UpdateStep, updateState } from "./update-state";

// Squirrel normally finishes locally. A missing terminal event must not leave an open server or block Retry.
const UPDATE_PREPARE_TIMEOUT_MS = 5 * 60_000;

export interface UpdaterOptions {
  readonly clock: Pick<Clock, "after">;
  readonly enabled: boolean;
  readonly installed: string;
  readonly userData: string;
  readonly executable: string;
  readonly native: Pick<AutoUpdater, "on" | "setFeedURL" | "checkForUpdates" | "quitAndInstall">;
  readonly emit: (state: UpdateState) => void;
  readonly info?: typeof authInfo;
}

async function canReplace(executable: string) {
  // .../Cove.app/Contents/MacOS/Cove. A translocated app or one on a mounted DMG must be moved first.
  if (executable.includes("/AppTranslocation/")) return false;
  try {
    await access(resolve(executable, "../../../.."), constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

async function download(offer: Offer, path: string, signal: AbortSignal, progress: (received: number) => void) {
  const { target, release } = offer;
  const hash = createHash("sha256");
  let received = 0;
  const response = await hubRequest(
    { ...target, signal },
    {
      method: "GET",
      path: releaseUrlPath({ version: release.version, target: release.target, file: DESKTOP_ZIP }),
      headers: { accept: "application/octet-stream" },
      receive: (body) =>
        saveDownload(body, { path, size: release.size }, (bytes) => {
          received += bytes.length;
          if (received > release.size) throw new HubResponseError("oversized update");
          hash.update(bytes);
          progress(received);
        }),
    },
  );
  if (response.status !== 200) throw new Error("Update download failed");
  return { received, sha256: hash.digest("hex") };
}

/** A single app-wide transfer. Only user actions start a download or request a restart. */
export class AppUpdater {
  readonly #sources = new Map<string, UpdateSource>();
  readonly #abort = new AbortController();
  #pairing: UpdateSource | undefined;
  #pairingAttempt = 0;
  #checkingLocation = false;
  #step: UpdateStep | undefined;
  #installing = false;
  #finish: ((failure?: UpdateFailure) => void) | undefined;

  constructor(private readonly options: UpdaterOptions) {
    if (!options.enabled) return;
    options.native.on("update-downloaded", () => this.#finish?.());
    options.native.on("update-not-available", () => this.#finish?.("prepare"));
    options.native.on("error", (error) => {
      if (this.#finish) this.#finish(/read-only volume|translocat/i.test(error.message) ? "move_to_applications" : "prepare");
      else if (this.#installing) this.#failed("install");
    });
  }

  #selection(currentHubId?: string) {
    const sources = this.#pairing ? [...this.#sources.values(), this.#pairing] : this.#sources.values();
    return selectUpdate(this.options.installed, this.options.enabled, sources, currentHubId);
  }

  get state(): UpdateState {
    return updateState(this.#selection(), this.#step);
  }

  #source(target: HubTarget, info: AuthInfo): UpdateSource {
    return { hubId: info.hub_id, target, required: compatibility(info, this.options.installed) === "client_outdated", release: info.latest_client?.desktop };
  }

  observe(target: HubTarget, info: AuthInfo): void {
    if (!this.options.enabled) return;
    if (this.#pairing?.hubId === info.hub_id) this.#pairing = undefined;
    this.#sources.set(info.hub_id, this.#source(target, info));
    this.#changed();
  }

  /** A probe can finish after its card closes, or after a newer link replaces it. */
  beginPairing() {
    this.dismissPairing();
    const attempt = this.#pairingAttempt;
    return (target: HubTarget, info: AuthInfo) => {
      if (!this.options.enabled || attempt !== this.#pairingAttempt) return;
      this.#pairing = this.#source(target, info);
      this.#changed();
    };
  }

  dismissPairing(): void {
    this.#pairingAttempt++;
    if (!this.#pairing) return;
    this.#pairing = undefined;
    this.#changed();
  }

  forget(hubId: string): void {
    if (this.#pairing?.hubId === hubId) this.#pairing = undefined;
    this.#sources.delete(hubId);
    this.#changed();
  }

  #changed(): void {
    if (this.#step?.kind === "failed" && !this.#selection().offer) this.#step = undefined;
    if (!this.#abort.signal.aborted && this.options.enabled) this.options.emit(this.state);
  }

  async check(): Promise<UpdateState> {
    const sources = [...this.#sources.values()];
    if (this.#pairing) sources.push(this.#pairing);
    await Promise.all(
      sources.map(async (source) => {
        const { target, hubId } = source;
        const info = await (this.options.info ?? authInfo)({ ...target, signal: this.#abort.signal }).catch(() => undefined);
        const next = info?.hub_id === hubId ? this.#source(target, info) : { ...source, required: false, release: undefined };
        // A reconnect or a leave while this read was pending takes precedence.
        if (this.#pairing === source) this.#pairing = next;
        else if (this.#sources.get(hubId) === source) this.#sources.set(hubId, next);
      }),
    );
    this.#changed();
    return this.state;
  }

  async start(currentHubId?: string): Promise<void> {
    if (this.#abort.signal.aborted || this.#checkingLocation || (this.#step && this.#step.kind !== "failed") || !this.#selection().offer) return;
    // Reserve the transfer before awaiting access, without flashing download progress on read-only volumes.
    this.#checkingLocation = true;
    const writable = await canReplace(this.options.executable);
    this.#checkingLocation = false;
    const { offer, required } = this.#selection(currentHubId);
    if (!offer || this.#abort.signal.aborted) return;
    if (!writable) return this.#failed("move_to_applications");
    const { version, size: total } = offer.release;
    const dir = join(this.options.userData, "updates", version);
    const path = join(dir, DESKTOP_ZIP);
    let percent = -1;
    const progress = (received: number) => {
      const next = updatePercent(received, total);
      if (next === percent) return;
      percent = next;
      this.#step = { kind: "downloading", version, received, total, required };
      this.#changed();
    };
    progress(0);
    let failure: UpdateFailure | undefined;
    try {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const result = await download(offer, path, this.#abort.signal, progress);
      const next = afterDownload(offer.release, result.received, result.sha256, required);
      if (next.kind === "failed") failure = next.reason;
      else {
        this.#step = next;
        this.#changed();
        if (!this.#abort.signal.aborted) failure = await this.#prepare(path, total);
      }
    } catch (error) {
      failure = error instanceof HubResponseError ? "integrity" : this.#step?.kind === "preparing" ? "prepare" : "download";
    } finally {
      // Remove our copy before enabling Retry. Squirrel has already extracted its own bundle.
      await rm(path, { force: true }).catch((error) => reportDetached("remove_update", error));
    }
    if (this.#abort.signal.aborted) return;
    if (failure) return this.#failed(failure);
    this.#step = { kind: "ready", version, required };
    this.#changed();
  }

  async #prepare(path: string, size: number) {
    const feed = await openUpdateFeed(path, size);
    const cancelDeadline = this.options.clock.after(UPDATE_PREPARE_TIMEOUT_MS, () => this.#finish?.("prepare"));
    try {
      if (this.#abort.signal.aborted) return "prepare";
      return await new Promise<UpdateFailure | undefined>((resolve) => {
        this.#finish = resolve;
        this.options.native.setFeedURL({ url: feed.url });
        this.options.native.checkForUpdates();
      });
    } finally {
      cancelDeadline();
      this.#finish = undefined;
      feed.close();
    }
  }

  #failed(reason: UpdateFailure): void {
    this.#installing = false;
    this.#step = { kind: "failed", reason, required: this.state.required };
    this.#changed();
  }

  install(): void {
    if (this.#installing || this.#step?.kind !== "ready" || this.#abort.signal.aborted) return;
    this.#installing = true;
    try {
      this.options.native.quitAndInstall();
    } catch {
      this.#failed("install");
    }
  }

  stop(): void {
    this.#abort.abort();
    this.#finish?.("prepare");
  }
}
