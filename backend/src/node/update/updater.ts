// Node self-updater: downloads from hub `/releases` over pinned TLS (`hub-tls.ts`), verifies SHA-256 and
// Ed25519 signature, preflight-probes the new binary, switches the installed version, rolls back if
// the new binary fails to start, and never restarts or kills the programs running in the terminal manager.
import { chmod, copyFile, open, rename, stat } from "node:fs/promises";
import { basename } from "node:path";
import { timestampFromMillis } from "@agent-bridge/protocol";

import type { Clock } from "../../platform/clock.js";
import { sha256Hex, verifyEd25519Signature } from "../../platform/crypto.js";
import type { CommandRunner } from "../../platform/process.js";
import { NODE_LOCAL_FORMAT_VERSION, UPDATE_PROBE_MS, WINDOWS_UPDATE_PROBE_MS } from "../../shared/constants.js";
import { readJsonFile, removeIfExists, SECURE_FILE_MODE, writeJsonAtomic } from "../../shared/json-file.js";
import { errorCodeForLog, type Logger, noopLogger } from "../../shared/log.js";
import { isReleaseVersion, WINDOWS_BINARY } from "../../shared/release-path.js";
import type { HubClient } from "../hub-link/hub-client.js";
import {
  decidePendingUpdateOutcome,
  type PendingUpdateRecord,
  PendingUpdateSchema,
  type ReleaseArch,
  type ReleasePlatform,
  releaseAssetPaths,
  type UpdateRequest,
  type UpdateStatusReport,
} from "./machine.js";
import { WindowsBinaries, type WindowsUpdateIO } from "./windows.js";

export interface BinaryProbeResult {
  readonly ok: boolean;
  readonly error?: string;
}

export interface NodeUpdaterOptions {
  readonly nodeVersion: string;
  readonly pendingFile: string;
  readonly binPath?: string;
  readonly platform?: ReleasePlatform;
  readonly windowsIO?: WindowsUpdateIO;
  readonly arch?: ReleaseArch;
  /** Compiled-in or configured Ed25519 SPKI public key PEM used to verify release signatures. */
  readonly releasePublicKeyPem?: string;
  readonly hub: Pick<HubClient, "download">;
  readonly runner: CommandRunner;
  readonly clock: Clock;
  readonly reportStatus: (status: UpdateStatusReport) => void;
  /** Invoked after swap & probe pass; should stop node with `{ detachTerminals: true }` so service manager restarts it. */
  readonly onRestartForUpdate?: () => Promise<void>;
  /** Custom startup probe for tests or supervisors; defaults to running `<bin> version`. */
  readonly probeBinary?: (binPath: string, expectedVersion: string) => Promise<BinaryProbeResult>;
  readonly log?: Logger;
}

function detectPlatform(): ReleasePlatform {
  if (process.platform === "darwin") return "macos";
  if (process.platform === "win32") return "windows";
  return "linux";
}

function detectArch(): ReleaseArch {
  return process.arch === "arm64" ? "arm64" : "x64";
}

async function writeExecutableFile(path: string, bytes: Uint8Array): Promise<void> {
  const fh = await open(path, "w", 0o755);
  try {
    await fh.writeFile(bytes);
    await fh.sync();
  } finally {
    await fh.close();
  }
  await chmod(path, 0o755);
}

export class NodeUpdater {
  readonly #nodeVersion: string;
  readonly #pendingFile: string;
  readonly #binPath: string | undefined;
  readonly #platform: ReleasePlatform;
  readonly #arch: ReleaseArch;
  readonly #windows?: WindowsBinaries;
  readonly #releasePublicKeyPem: string | undefined;
  readonly #hub: NodeUpdaterOptions["hub"];
  readonly #runner: CommandRunner;
  readonly #clock: Clock;
  readonly #reportStatus: (status: UpdateStatusReport) => void;
  readonly #onRestartForUpdate: (() => Promise<void>) | undefined;
  readonly #probeBinary: (binPath: string, expectedVersion: string) => Promise<BinaryProbeResult>;
  readonly #log: Logger;

  #running: { request: UpdateRequest; readonly result: Promise<UpdateStatusReport> } | undefined;

  constructor(options: NodeUpdaterOptions) {
    this.#nodeVersion = options.nodeVersion;
    this.#pendingFile = options.pendingFile;
    this.#binPath = options.binPath;
    this.#platform = options.platform ?? detectPlatform();
    this.#arch = options.arch ?? detectArch();
    if (this.#platform === "windows" && this.#binPath && basename(this.#binPath).toLowerCase() === WINDOWS_BINARY.installed) this.#windows = new WindowsBinaries(this.#binPath, options.windowsIO);
    this.#releasePublicKeyPem = options.releasePublicKeyPem;
    this.#hub = options.hub;
    this.#runner = options.runner;
    this.#clock = options.clock;
    this.#reportStatus = options.reportStatus;
    this.#onRestartForUpdate = options.onRestartForUpdate;
    this.#probeBinary = options.probeBinary ?? ((bin, expected) => this.#defaultProbe(bin, expected));
    this.#log = options.log ?? noopLogger;
  }

  async cleanupAtStartup(): Promise<void> {
    if (!this.#windows || this.#running) return;
    await this.#windows.discardStaged();
    await this.cleanupOldBinaries();
  }

  async cleanupOldBinaries(): Promise<void> {
    await this.#windows?.prune(this.#pendingFile);
  }

  /** Reports completion or external rollback of any pending update once the node connects to hub. */
  async reconcileOnConnect(): Promise<UpdateStatusReport | undefined> {
    const loaded = await readJsonFile(this.#pendingFile, PendingUpdateSchema);
    if (!loaded.ok) return undefined;
    const report = decidePendingUpdateOutcome(loaded.value, this.#nodeVersion);
    await removeIfExists(this.#pendingFile);
    if (!this.#windows && report.state === "done") {
      await removeIfExists(loaded.value.prev_bin_path);
    }
    this.#reportStatus(report);
    if (this.#windows) await this.cleanupOldBinaries();
    this.#log.info("node_update_reconciled", { version: report.version, state: report.state, ...(report.error === undefined ? {} : { error: report.error }) });
    return report;
  }

  /** Executes a full self-update cycle: download -> SHA-256 + Ed25519 verify -> probe -> swap -> restart or rollback. */
  async applyUpdate(request: UpdateRequest): Promise<UpdateStatusReport> {
    const running = this.#running;
    if (running) {
      if (running.request.version !== request.version) return this.#fail(request, "update_in_progress");
      // After a reconnect the hub asks again for what is still being downloaded, and may count it in a round by now.
      running.request = { ...running.request, ...request };
      this.#report(request, "updating");
      return running.result;
    }
    if (request.version === this.#nodeVersion) {
      return this.#report(request, "done");
    }

    this.#report(request, "updating");
    const run = { request, result: Promise.resolve().then(() => this.#runUpdate(request)) };
    this.#running = run;
    try {
      return await run.result;
    } finally {
      this.#running = undefined;
    }
  }

  async #runUpdate(request: UpdateRequest): Promise<UpdateStatusReport> {
    if (!this.#binPath) return this.#fail(request, "update_unsupported");
    if (this.#platform === "windows" && (!this.#windows || this.#arch !== "x64" || !isReleaseVersion(this.#nodeVersion))) return this.#fail(request, "update_unsupported");
    if (this.#windows && !isReleaseVersion(request.version)) return this.#fail(request, "download_failed");
    const currentBinExists = await stat(this.#binPath)
      .then((s) => s.isFile())
      .catch(() => false);
    if (!currentBinExists) return this.#fail(request, "update_unsupported");

    if (!this.#releasePublicKeyPem) return this.#fail(request, "signature_invalid");

    const downloaded = await this.#downloadAndVerify(request, this.#releasePublicKeyPem);
    if (!downloaded.ok) return this.#fail(request, downloaded.error);

    if (this.#windows) return this.#installWindows(request, downloaded.bytes, this.#windows);

    const stagedPath = `${this.#binPath}.new`;
    const prevPath = `${this.#binPath}.prev`;
    try {
      await writeExecutableFile(stagedPath, downloaded.bytes);
      const preflight = await this.#probeBinary(stagedPath, request.version);
      if (!preflight.ok) {
        await removeIfExists(stagedPath);
        return this.#fail(request, preflight.error ?? "rollback_start_failed");
      }

      await copyFile(this.#binPath, prevPath);
      await chmod(prevPath, 0o755);

      await this.#recordPending(request, this.#binPath, prevPath);
      await rename(stagedPath, this.#binPath);

      const postSwap = await this.#verifyAndRestart(request, this.#binPath, prevPath);
      return postSwap;
    } catch (error) {
      await removeIfExists(stagedPath);
      this.#log.error("node_update_io_failed", { version: request.version, code: errorCodeForLog(error, "io_error") });
      return this.#fail(request, "download_failed");
    }
  }

  async #recordPending(request: UpdateRequest, binPath: string, prevPath: string): Promise<void> {
    const { round } = this.#latest(request);
    const pendingRecord: PendingUpdateRecord = {
      format: NODE_LOCAL_FORMAT_VERSION,
      ...(round === undefined ? {} : { round }),
      version: request.version,
      previous_version: this.#nodeVersion,
      bin_path: binPath,
      prev_bin_path: prevPath,
      started_at: timestampFromMillis(this.#clock.now()),
    };
    await writeJsonAtomic(this.#pendingFile, pendingRecord, SECURE_FILE_MODE);
  }

  async #installWindows(request: UpdateRequest, bytes: Uint8Array, binaries: WindowsBinaries): Promise<UpdateStatusReport> {
    const { cli, staged } = binaries;
    try {
      await writeExecutableFile(staged, bytes);
      const check = await this.#probeBinary(staged, request.version);
      if (!check.ok) return this.#fail(request, check.error ?? "rollback_start_failed");
      const previous = await binaries.backupPath(this.#nodeVersion);
      await this.#recordPending(request, cli, previous);
      try {
        await binaries.move(cli, previous);
      } catch (error) {
        await removeIfExists(this.#pendingFile);
        throw error;
      }
      try {
        await binaries.move(staged, cli);
      } catch (error) {
        await this.#rollback(cli, previous);
        throw error;
      }
      return await this.#verifyAndRestart(request, cli, previous);
    } catch (error) {
      this.#log.error("node_update_io_failed", { version: request.version, code: errorCodeForLog(error, "io_error") });
      return this.#fail(request, "download_failed");
    } finally {
      await binaries.discardStaged();
    }
  }

  async #downloadAndVerify(request: UpdateRequest, publicKeyPem: string): Promise<{ readonly ok: true; readonly bytes: Uint8Array } | { readonly ok: false; readonly error: string }> {
    const assets = releaseAssetPaths(request.version, this.#platform, this.#arch);
    const fetch = (path: string) => this.#hub.download(path, { anonymous: true, resume: true }).catch(() => undefined);
    const [binRes, sigRes] = await Promise.all([fetch(assets.binaryPath), fetch(assets.signaturePath)]);

    if (!binRes?.ok || !binRes.bytes || !sigRes?.ok || !sigRes.bytes) {
      return { ok: false, error: "download_failed" };
    }
    if (request.sha256 !== undefined && sha256Hex(binRes.bytes) !== request.sha256.toLowerCase()) {
      return { ok: false, error: "download_failed" };
    }
    if (!verifyEd25519Signature(binRes.bytes, sigRes.bytes, publicKeyPem)) {
      return { ok: false, error: "signature_invalid" };
    }
    return { ok: true, bytes: binRes.bytes };
  }

  async #verifyAndRestart(request: UpdateRequest, binPath: string, prevPath: string): Promise<UpdateStatusReport> {
    try {
      const check = await this.#probeBinary(binPath, request.version);
      if (!check.ok) {
        await this.#rollback(binPath, prevPath);
        return this.#fail(request, check.error ?? "rollback_start_failed");
      }
      if (this.#onRestartForUpdate) {
        await this.#onRestartForUpdate();
      }
      const { round } = this.#latest(request);
      return { ...(round === undefined ? {} : { round }), version: request.version, state: "updating" };
    } catch (error) {
      this.#log.error("node_update_restart_failed_rolling_back", { version: request.version, code: errorCodeForLog(error, "rollback_start_failed") });
      await this.#rollback(binPath, prevPath);
      return this.#fail(request, "rollback_start_failed");
    }
  }

  async #rollback(binPath: string, prevPath: string): Promise<void> {
    if (this.#windows) await this.#windows.move(prevPath, binPath);
    else await rename(prevPath, binPath).catch(() => undefined);
    await removeIfExists(this.#pendingFile);
  }

  async #defaultProbe(binPath: string, expectedVersion: string): Promise<BinaryProbeResult> {
    const res = await this.#runner.exec(binPath, ["version"], { timeoutMs: this.#windows ? WINDOWS_UPDATE_PROBE_MS : UPDATE_PROBE_MS });
    if (res.exitCode !== 0) {
      return { ok: false, error: "rollback_start_failed" };
    }
    const reported = res.stdout.trim();
    if (reported.length === 0 || (expectedVersion.length > 0 && reported !== expectedVersion)) {
      return { ok: false, error: "rollback_start_failed" };
    }
    return { ok: true };
  }

  /** The request being worked on may have been asked for again since, now with a round. */
  #latest(request: UpdateRequest): UpdateRequest {
    const running = this.#running?.request;
    return running?.version === request.version ? running : request;
  }

  #fail(request: UpdateRequest, error: string): UpdateStatusReport {
    this.#log.warn("node_update_failed", { version: request.version, code: error });
    return this.#report(this.#latest(request), "failed", error);
  }

  #report({ round, version }: UpdateRequest, state: UpdateStatusReport["state"], error?: string): UpdateStatusReport {
    const report: UpdateStatusReport = { ...(round === undefined ? {} : { round }), version, state, ...(error === undefined ? {} : { error }) };
    this.#reportStatus(report);
    return report;
  }
}
