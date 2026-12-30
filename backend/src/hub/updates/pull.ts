// A single background check per hub. Device reads never wait for HTTP or a signature check.
import type { ReleaseError } from "../../ops/index.js";
import type { Scheduler } from "../../platform/clock.js";
import { RELEASE_DOWNLOAD_MS, RELEASE_INTERVAL_MS, RELEASE_THROTTLE_MS } from "../../shared/constants.js";
import { runDetached } from "../../shared/detached.js";
import { errorCodeForLog, type Logger } from "../../shared/log.js";
import { compareVersions, isDesktopFile, type ReleaseTarget, releaseTarget } from "../../shared/release.js";
import type { ReleaseCatalog } from "./catalog.js";
import type { ReleaseStore } from "./releases.js";
import { ReleaseFailure, type RemoteRelease, type releaseSource } from "./source.js";

interface PullOptions {
  readonly source: ReturnType<typeof releaseSource>;
  readonly catalog: ReleaseCatalog;
  readonly hub: ReleaseTarget;
  readonly current: string;
  readonly nodes: () => Promise<readonly { platform: string; arch: string | null }[]>;
  readonly hasMacDesktop: () => Promise<boolean>;
  readonly changed: () => Promise<void>;
  readonly now: () => number;
  readonly log: Logger;
}

export class ReleasePull {
  #last = 0;
  #force = true;
  #flight: Promise<void> | undefined;
  #desktopFlight: Promise<void> | undefined;
  #pendingDesktop: (() => Promise<void>) | undefined;
  #error: ReleaseError | undefined;
  #controller = new AbortController();
  #stopped = false;
  #requested = new Set<ReleaseTarget>();
  // A shared check may drain several batches. Keep each platform's failure through the throttle window.
  #checked = new Map<ReleaseTarget, ReleaseError["reason"] | undefined>();

  constructor(private readonly options: PullOptions) {}

  get status() {
    return { checking: !!this.#flight, ...(this.#error && { check_error: this.#error }) };
  }

  start(scheduler: Scheduler) {
    const timer = scheduler.scheduleEvery(() => this.request(), RELEASE_INTERVAL_MS);
    this.request();
    return async () => {
      timer.cancel();
      this.#stopped = true;
      this.#controller.abort();
      await this.settled();
    };
  }

  /** Shutdown waits for both workers, while check() waits only for hub and node binaries. */
  async settled(): Promise<void> {
    await this.#flight;
    await this.#desktopFlight;
  }

  async replaceToken(token: string) {
    await this.options.source.save(token);
    if (!(await this.options.catalog.has(this.options.current, this.options.hub))) this.#requested.add(this.options.hub);
    // Queue the missing platform and the forced check together before the old request can drain.
    this.#controller.abort();
    this.#controller = new AbortController();
    this.#force = true;
    this.#checked.clear();
    this.request();
  }

  request() {
    runDetached("check_releases", this.check(), () => this.options.log.error("release_check_failed", { reason: "network" }));
  }

  /** Checks now, bypassing the throttle, and shares a check already in flight. */
  checkNow(): Promise<void> {
    if (this.#stopped) return Promise.resolve();
    if (this.#flight === undefined) {
      this.#force = true;
      this.request();
    }
    return this.#flight ?? Promise.resolve();
  }

  // Only an install of the running version may request a new platform.
  downloads(scheduler: Scheduler): ReleaseStore {
    const { catalog, current } = this.options;
    return {
      clientRelease: (version) => catalog.clientRelease(version),
      readFile: (file) => catalog.store.readFile(file),
      size: (file) => catalog.store.size(file),
      openDownload: async (file, from) => {
        const cached = await catalog.store.openDownload(file, from);
        if (cached || isDesktopFile(file.file) || file.version !== current) return cached;
        if (!this.#checked.has(file.target) || this.options.now() - this.#last >= RELEASE_THROTTLE_MS) this.#requested.add(file.target);
        // Bound this HTTP wait even when the shared check fetches several assets. Other waiters still need the pull.
        const deadline = Promise.withResolvers<never>();
        const timer = scheduler.scheduleOnce(() => deadline.reject(new ReleaseFailure("network")), RELEASE_DOWNLOAD_MS);
        try {
          await Promise.race([this.check(), deadline.promise]);
        } finally {
          timer.cancel();
        }
        const downloaded = await catalog.store.openDownload(file, from);
        const reason = this.#checked.get(file.target);
        if (!downloaded && reason) throw new ReleaseFailure(reason);
        return downloaded;
      },
    };
  }

  check(): Promise<void> {
    if (this.#stopped) return Promise.resolve();
    if (this.#flight !== undefined) return this.#flight;
    if (!this.#force && !this.#requested.size && this.options.now() - this.#last < RELEASE_THROTTLE_MS) return Promise.resolve();
    const run = async () => {
      try {
        await this.#drain();
      } finally {
        this.#flight = undefined;
        await this.#publish();
      }
    };
    this.#flight = Promise.resolve().then(run);
    return this.#flight;
  }

  async #publish() {
    const { log } = this.options;
    await this.options.changed().catch((cause) => log.error("release_publish_failed", { error: errorCodeForLog(cause, cause instanceof Error ? cause.message : undefined) }));
  }

  #recordCheck(targets: Set<ReleaseTarget>, reason?: ReleaseError["reason"]) {
    for (const target of targets) this.#checked.set(target, reason);
  }

  async #drain() {
    // Publish "checking" before the first HTTP request so clients see a manual check at once.
    await this.#publish();
    do {
      const { log, now } = this.options;
      const { signal } = this.#controller;
      this.#force = false;
      const requested = this.#requested;
      this.#requested = new Set();
      if (now() - this.#last >= RELEASE_THROTTLE_MS) this.#checked.clear();
      this.#recordCheck(requested);
      this.#last = now();
      let error: ReleaseError | undefined;
      let desktop: (() => Promise<void>) | undefined;
      try {
        desktop = await this.#pull(signal, requested);
      } catch (cause) {
        error = { name: "release_check_failed", reason: cause instanceof ReleaseFailure ? cause.reason : "network" };
      }
      if (signal.aborted) continue;
      this.#recordCheck(requested, error?.reason);
      this.#error = error;
      if (error) log.warn(error.name, { reason: error.reason });
      if (desktop && !signal.aborted) {
        // Publish binaries first. While a ZIP downloads, keep only the newest follow-up check.
        this.#pendingDesktop = desktop;
        this.#desktopFlight ??= this.#drainDesktop();
      }
    } while (!this.#stopped && (this.#requested.size || this.#force));
  }

  async #drainDesktop() {
    while (this.#pendingDesktop) {
      const next = this.#pendingDesktop;
      this.#pendingDesktop = undefined;
      await next().catch(() => this.options.log.warn("desktop_check_failed", { version: this.options.current }));
    }
    this.#desktopFlight = undefined;
  }

  async #pull(signal: AbortSignal, requested: Set<ReleaseTarget>) {
    const { catalog, hub, current, nodes, source } = this.options;
    const client = await source.open(signal);
    const latest = await client.release();
    const targets = new Set<ReleaseTarget>([hub]);
    for (const node of await nodes()) {
      const target = releaseTarget(node.platform, node.arch ?? "");
      if (target) targets.add(target);
    }
    // Installation precedes node registration. Include that platform if Update All is already available.
    for (const target of requested) targets.add(target);
    const same = latest.version === current;
    const newer = compareVersions(latest.version, current) > 0 && compareVersions(latest.version, catalog.available(current)?.version ?? current) >= 0;
    let running = same ? latest : undefined;
    try {
      if (same || newer) await this.#stage(latest, targets);
    } finally {
      // A broken newer bundle must not prevent installation from a valid current tag.
      if (!same && requested.size && !signal.aborted) {
        running = await client.release(current);
        await this.#stage(running, requested);
      }
    }
    return async () => {
      if (signal.aborted || !(await this.options.hasMacDesktop())) return;
      if (!catalog.clientRelease(current)?.desktop && !signal.aborted) await this.#desktop(current, () => running ?? client.release(current));
      if (newer && !signal.aborted) await this.#desktop(latest.version, () => latest);
    };
  }

  async #desktop(version: string, resolve: () => RemoteRelease | Promise<RemoteRelease>) {
    try {
      const { desktop } = await resolve();
      if (desktop) await this.options.catalog.importDesktop(version, desktop);
    } catch {
      this.options.log.warn("desktop_release_failed", { version });
    }
  }

  async #stage(release: RemoteRelease, targets: Set<ReleaseTarget>) {
    const { catalog } = this.options;
    const missing: ReleaseTarget[] = [];
    for (const target of targets) if (!(await catalog.has(release.version, target, release.hasSsh(target)))) missing.push(target);
    if (missing.length && !(await catalog.importRelease(release.version, missing, release))) throw new ReleaseFailure("network");
  }
}
