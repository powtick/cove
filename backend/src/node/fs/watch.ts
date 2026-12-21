// Non-recursive file/directory watch manager (`fs/watch`, `fs/unwatch`) with `FS_WATCH_COALESCE_MS` debouncing.
import { stat } from "node:fs/promises";
import { join } from "node:path";
import type { JsonValue } from "@agent-bridge/protocol";

import { OPS } from "../../ops/index.js";
import type { Scheduler, TimerHandle } from "../../platform/clock.js";
import { createNodeFsWatchFactory, type FsWatchFactory, type FsWatchHandle } from "../../platform/watch.js";
import { FS_WATCH_COALESCE_MS } from "../../shared/constants.js";
import { runDetached } from "../../shared/detached.js";
import type { OpCallOutcome } from "../hub-link/control.js";
import type { FileWorkLimiter } from "./limiter.js";
import type { PathPolicy } from "./policy.js";

export interface FsWatchManagerOptions {
  readonly work: FileWorkLimiter;
  readonly policy: PathPolicy;
  readonly scheduler: Scheduler;
  readonly generateId: () => string;
  readonly onChanged: (watchId: string, paths: readonly string[]) => void;
  readonly watchFactory?: FsWatchFactory;
  readonly coalesceMs?: number;
}

interface ActiveWatch {
  readonly id: string;
  readonly session: string;
  readonly realPath: string;
  readonly isDir: boolean;
  readonly handle: FsWatchHandle;
  readonly pendingPaths: Set<string>;
  flushing?: boolean;
  timer?: TimerHandle | undefined;
}

export class FsWatchManager {
  readonly #work: FileWorkLimiter;
  readonly #policy: PathPolicy;
  readonly #scheduler: Scheduler;
  readonly #generateId: () => string;
  readonly #onChanged: (watchId: string, paths: readonly string[]) => void;
  readonly #watchFactory: FsWatchFactory;
  readonly #coalesceMs: number;
  readonly #watches = new Map<string, ActiveWatch>();
  #generation = 0;

  constructor(options: FsWatchManagerOptions) {
    this.#work = options.work;
    this.#policy = options.policy;
    this.#scheduler = options.scheduler;
    this.#generateId = options.generateId;
    this.#onChanged = options.onChanged;
    this.#watchFactory = options.watchFactory ?? createNodeFsWatchFactory();
    this.#coalesceMs = options.coalesceMs ?? FS_WATCH_COALESCE_MS;
  }

  get activeCount(): number {
    return this.#watches.size;
  }

  async watch(rawParams: JsonValue): Promise<OpCallOutcome> {
    const parsed = OPS["fs/watch"].params.safeParse(rawParams);
    if (!parsed.success) {
      return { ok: false, error: { name: "invalid_params", retryable: false, message: parsed.error.message } };
    }

    const generation = this.#generation;
    const checked = await this.#policy.resolveForRead(parsed.data.path);
    if (!checked.ok) {
      return { ok: false, error: { name: checked.error, retryable: false, message: checked.message } };
    }

    const info = await stat(checked.realPath).catch(() => undefined);
    if (!info) {
      return { ok: false, error: { name: "not_found", retryable: false, message: `path not found: ${parsed.data.path}` } };
    }

    if (generation !== this.#generation) return { ok: false, error: { name: "host_unreachable", retryable: false } };
    const watchId = this.#generateId();
    const isDir = info.isDirectory();
    const handle = this.#watchFactory.watch(checked.realPath, (filename) => {
      this.#recordEvent(watchId, filename);
    });

    this.#watches.set(watchId, {
      id: watchId,
      session: parsed.data.session,
      realPath: checked.realPath,
      isDir,
      handle,
      pendingPaths: new Set<string>(),
    });
    return { ok: true, result: { watch: watchId } };
  }

  unwatch(rawParams: JsonValue): OpCallOutcome {
    const parsed = OPS["fs/unwatch"].params.safeParse(rawParams);
    if (!parsed.success) {
      return { ok: false, error: { name: "invalid_params", retryable: false, message: parsed.error.message } };
    }
    const existing = this.#watches.get(parsed.data.watch);
    if (existing) {
      existing.timer?.cancel();
      existing.handle.close();
      this.#watches.delete(parsed.data.watch);
    }
    return { ok: true, result: {} };
  }

  closeAll(): void {
    this.#generation += 1;
    for (const active of this.#watches.values()) {
      active.timer?.cancel();
      active.handle.close();
    }
    this.#watches.clear();
  }

  #recordEvent(watchId: string, filename: string | undefined): void {
    const active = this.#watches.get(watchId);
    if (!active) return;
    const changedPath = active.isDir && filename !== undefined && filename.length > 0 ? join(active.realPath, filename) : active.realPath;
    active.pendingPaths.add(changedPath);
    this.#schedule(active);
  }

  #schedule(active: ActiveWatch): void {
    if (active.timer || active.flushing || !active.pendingPaths.size || this.#watches.get(active.id) !== active) return;
    active.timer = this.#scheduler.scheduleOnce(() => {
      active.timer = undefined;
      active.flushing = true;
      const flush = this.#work.run({ op: "fs/watch", path: active.realPath, session: active.session }, () => this.#flushWatch(active), undefined);
      runDetached(
        "fs_watch_flush",
        flush.finally(() => {
          active.flushing = false;
          // A queue timeout leaves the batch intact. New events during a flush form the next batch.
          this.#schedule(active);
        }),
      );
    }, this.#coalesceMs);
  }

  async #flushWatch(active: ActiveWatch): Promise<void> {
    if (this.#watches.get(active.id) !== active || active.pendingPaths.size === 0) return;
    const batch = [...active.pendingPaths];
    active.pendingPaths.clear();

    const visible: string[] = [];
    for (const candidate of batch) {
      if (!(await this.#policy.isDenied(candidate))) {
        visible.push(candidate);
      }
    }
    if (visible.length === 0 || this.#watches.get(active.id) !== active) return;
    visible.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    this.#onChanged(active.id, visible);
  }
}
