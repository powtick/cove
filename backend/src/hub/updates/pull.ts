// A single background check per hub. Device reads never wait for HTTP or a signature check.
import type { ReleaseError } from "../../ops/index.js";
import type { Scheduler } from "../../platform/clock.js";
import { RELEASE_DOWNLOAD_MS, RELEASE_INTERVAL_MS, RELEASE_THROTTLE_MS } from "../../shared/constants.js";
import { runDetached } from "../../shared/detached.js";
import { errorCodeForLog, type Logger } from "../../shared/log.js";
import { compareVersions, type ReleaseTarget, releaseTarget } from "../../shared/release.js";
import type { ReleaseCatalog } from "./catalog.js";
import type { ReleaseStore } from "./releases.js";
import { ReleaseFailure, type releaseSource } from "./source.js";

interface PullOptions {
  readonly source: ReturnType<typeof releaseSource>;
  readonly catalog: ReleaseCatalog;
  readonly hub: ReleaseTarget;
  readonly current: string;
  readonly nodes: () => Promise<readonly { platform: string; arch: string | null }[]>;
  readonly changed: () => Promise<void>;
  readonly now: () => number;
  readonly log: Logger;
}

export class ReleasePull {
  #last = 0;
  #force = true;
  #flight: Promise<void> | undefined;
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
      await this.#flight;
    };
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

  // Only an install of the running version may request a new platform.
  downloads(scheduler: Scheduler): ReleaseStore {
    const { catalog, current } = this.options;
    return {
      readFile: (file) => catalog.store.readFile(file),
      openDownload: async (file) => {
        const cached = await catalog.store.openDownload(file);
        if (cached || file.version !== current) return cached;
        if (!this.#checked.has(file.target) || this.options.now() - this.#last >= RELEASE_THROTTLE_MS) this.#requested.add(file.target);
        // Bound this HTTP wait even when the shared check fetches several assets. Other waiters still need the pull.
        const deadline = Promise.withResolvers<never>();
        const timer = scheduler.scheduleOnce(() => deadline.reject(new ReleaseFailure("network")), RELEASE_DOWNLOAD_MS);
        try {
          await Promise.race([this.check(), deadline.promise]);
        } finally {
          timer.cancel();
        }
        const downloaded = await catalog.store.openDownload(file);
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
    this.#flight = this.#drain().finally(() => {
      this.#flight = undefined;
    });
    return this.#flight;
  }

  #recordCheck(targets: Set<ReleaseTarget>, reason?: ReleaseError["reason"]) {
    for (const target of targets) this.#checked.set(target, reason);
  }

  async #drain() {
    do {
      const { log, now, changed, catalog, current } = this.options;
      const previous = catalog.available(current)?.version;
      const { signal } = this.#controller;
      this.#force = false;
      const requested = this.#requested;
      this.#requested = new Set();
      if (now() - this.#last >= RELEASE_THROTTLE_MS) this.#checked.clear();
      this.#recordCheck(requested);
      this.#last = now();
      let error: ReleaseError | undefined;
      try {
        await this.#pull(signal, requested);
      } catch (cause) {
        error = { name: "release_check_failed", reason: cause instanceof ReleaseFailure ? cause.reason : "network" };
      }
      if (signal.aborted) continue;
      this.#recordCheck(requested, error?.reason);
      const publish = this.#error?.reason !== error?.reason || previous !== catalog.available(current)?.version;
      this.#error = error;
      if (error) log.warn(error.name, { reason: error.reason });
      if (publish) {
        await changed().catch((cause) => log.error("release_publish_failed", { error: errorCodeForLog(cause, cause instanceof Error ? cause.message : undefined) }));
      }
    } while (!this.#stopped && (this.#requested.size || this.#force));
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
    if (latest.version === current) return this.#stage(latest, targets);
    try {
      if (compareVersions(latest.version, current) > 0 && compareVersions(latest.version, catalog.available(current)?.version ?? current) >= 0) {
        await this.#stage(latest, targets);
      }
    } finally {
      // A broken newer bundle must not prevent installation from a valid current tag.
      if (requested.size && !signal.aborted) await this.#stage(await client.release(current), requested);
    }
  }

  async #stage(release: ReleaseStore & { version: string; hasSsh(target: ReleaseTarget): boolean }, targets: Set<ReleaseTarget>) {
    const { catalog } = this.options;
    const missing: ReleaseTarget[] = [];
    for (const target of targets) if (!(await catalog.has(release.version, target, release.hasSsh(target)))) missing.push(target);
    if (missing.length && !(await catalog.importRelease(release.version, missing, release))) throw new ReleaseFailure("network");
  }
}
