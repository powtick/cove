// Stand-ins for what a hub test must not touch for real: timers that fire only when the test moves the clock, and
// a backup target that keeps its files in memory.
import { randomRecoveryKey } from "../../../src/hub/backup/key-bundle.js";
import { BACKUP_LAYOUT } from "../../../src/hub/backup/layout.js";
import type { BackupTarget } from "../../../src/hub/backup/local-target.js";
import type { BackupSources } from "../../../src/hub/backup/service.js";
import type { FsBlobStore } from "../../../src/hub/files/fs-blob-store.js";
import type { AttachmentStore } from "../../../src/hub/files/store.js";
import type { Scheduler, TimerHandle } from "../../../src/platform/clock.js";
import { AES_256_KEY_BYTES, SecretBox } from "../../../src/platform/crypto.js";

export const testMasterKey = new Uint8Array(AES_256_KEY_BYTES).fill(19);

/** Distinct, reproducible byte strings within a single fixture, including across hub restarts. */
export function fixtureRandom(): (size: number) => Uint8Array {
  let next = 0;
  return (size) => new Uint8Array(size).fill(++next);
}

/** For handler tests that do not actually open secrets. */
export const testSecretBox = new SecretBox(testMasterKey, fixtureRandom());

/** Timers that fire only when the suite moves the clock. */
export class FakeScheduler implements Scheduler {
  readonly #now: () => number;
  #timers: { at: number; every?: number; fn: () => void; cancelled: boolean }[] = [];

  constructor(now: () => number) {
    this.#now = now;
  }

  scheduleOnce(fn: () => void, delayMs: number): TimerHandle {
    const timer = { at: this.#now() + delayMs, fn, cancelled: false };
    this.#timers.push(timer);
    return { cancel: () => (timer.cancelled = true) };
  }

  scheduleEvery(fn: () => void, intervalMs: number): TimerHandle {
    const timer = { at: this.#now() + intervalMs, every: intervalMs, fn, cancelled: false };
    this.#timers.push(timer);
    return { cancel: () => (timer.cancelled = true) };
  }

  runDue(): void {
    const due = this.#timers.filter((t) => !t.cancelled && t.at <= this.#now());
    this.#timers = this.#timers.filter((t) => !t.cancelled && (t.at > this.#now() || t.every !== undefined));
    for (const t of due) {
      if (t.every !== undefined) t.at += t.every;
      t.fn();
    }
  }
}

/** Backups kept in memory: the service's bookkeeping is real, the files are not written anywhere. */
export class MemoryTarget implements BackupTarget {
  readonly #files = new Map<string, Map<string, Uint8Array>>();

  locate(name: string): string {
    return `memory/${name}`;
  }

  async create(backup: string): Promise<void> {
    this.#files.set(backup, new Map());
  }

  async writeFile(backup: string, rel: string, bytes: Uint8Array): Promise<void> {
    this.#files.get(backup)?.set(rel, bytes);
  }

  pathOf(backup: string, rel: string): string {
    return `${backup}/${rel}`;
  }

  async copyTree(): Promise<string[]> {
    return [];
  }

  async removeIncomplete(): Promise<void> {
    for (const [backup, files] of this.#files) {
      if (!files.has(BACKUP_LAYOUT.manifest)) this.#files.delete(backup);
    }
  }

  async complete() {
    return [];
  }

  async size(backup: string): Promise<number> {
    return [...(this.#files.get(backup)?.values() ?? [])].reduce((n, b) => n + b.length, 0);
  }

  async remove(backup: string): Promise<void> {
    this.#files.delete(backup);
  }
}

export const backupSources: BackupSources = {
  dumpDatabase: async () => undefined,
  plainFiles: async () => ({ "config.json": new TextEncoder().encode("{}") }),
  trees: () => [],
  secrets: async () => ({ "master.key": new Uint8Array([1, 2, 3]) }),
  recoveryKey: async () => randomRecoveryKey(new Uint8Array(32).fill(4)),
};

const unexpectedAttachment = (): never => {
  throw new Error("this fixture has no attachment files");
};

/** Non-file suites still do startup recovery, over an empty attachment directory. */
export const unusedAttachmentStore: AttachmentStore = {
  append: unexpectedAttachment,
  digest: unexpectedAttachment,
  place: unexpectedAttachment,
  discard: unexpectedAttachment,
  partials: async () => [],
  retire: unexpectedAttachment,
  pathOf: unexpectedAttachment,
};

/** A test that does not open the file panel has no relay I/O. */
export const unusedFsBlobStore: FsBlobStore = {
  write: unexpectedAttachment,
  read: unexpectedAttachment,
  discard: unexpectedAttachment,
};
