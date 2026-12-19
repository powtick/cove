// Persistent registry of local workspace directories (`~/.cove/node/repos.json`, format 1, mode 0600).
// Worktrees themselves are read live via `git worktree list`, never cached here.
import { resolve } from "node:path";
import { TimestampSchema } from "@agent-bridge/protocol";
import * as z from "zod";

import { moveWorkspace } from "../../ops/workspace-order.js";
import type { Clock } from "../../platform/clock.js";
import { NODE_LOCAL_FORMAT_VERSION } from "../../shared/constants.js";
import { readJsonFile, writeJsonAtomic } from "../../shared/json-file.js";
import { samePathFor } from "../../shared/path-forms.js";

export const RepoEntrySchema = z.object({
  id: z.string().min(1),
  path: z.string().min(1),
  added_at: TimestampSchema,
  source: z.enum(["discovered", "added"]),
});
export type RepoEntry = z.infer<typeof RepoEntrySchema>;

const ReposFileSchema = z.object({
  format: z.literal(NODE_LOCAL_FORMAT_VERSION),
  repos: z.array(RepoEntrySchema),
});

export class RepoRegistry {
  readonly #path: string;
  readonly #clock: Clock;
  readonly #generateId: () => string;
  readonly #platform: NodeJS.Platform;
  #writing: Promise<unknown> = Promise.resolve();
  #byId = new Map<string, RepoEntry>();

  constructor(options: { readonly path: string; readonly clock: Clock; readonly generateId: () => string; readonly platform?: NodeJS.Platform }) {
    this.#path = options.path;
    this.#clock = options.clock;
    this.#generateId = options.generateId;
    this.#platform = options.platform ?? process.platform;
  }

  load(): Promise<void> {
    return this.#write(async () => {
      const res = await readJsonFile(this.#path, ReposFileSchema);
      if (!res.ok && res.kind !== "missing") throw new Error(res.message);
      this.#byId = new Map((res.ok ? res.value.repos : []).map((repo) => [repo.id, repo]));
    });
  }

  list(): RepoEntry[] {
    return [...this.#byId.values()];
  }

  getById(id: string): RepoEntry | undefined {
    return this.#byId.get(id);
  }

  getByPath(dirPath: string): RepoEntry | undefined {
    const normalized = resolve(dirPath);
    for (const entry of this.#byId.values()) {
      if (samePathFor(this.#platform, entry.path, normalized)) return entry;
    }
    return undefined;
  }

  /** Registers a directory (idempotent by normalized absolute path). */
  register(dirPath: string, source: RepoEntry["source"], preferredId?: string): Promise<RepoEntry> {
    return this.#write(async () => {
      const normalized = resolve(dirPath);
      const existing = this.getByPath(normalized);
      if (existing) return existing;
      const entry = { id: preferredId ?? this.#generateId(), path: normalized, added_at: new Date(this.#clock.now()).toISOString(), source };
      const next = new Map(this.#byId);
      next.set(entry.id, entry);
      await this.#persist([...next.values()]);
      return entry;
    });
  }

  remove(id: string): Promise<boolean> {
    return this.#write(async () => {
      if (!this.#byId.has(id)) return false;
      await this.#persist(this.list().filter((repo) => repo.id !== id));
      return true;
    });
  }

  move(id: string, before?: string): Promise<boolean> {
    return this.#write(async () => {
      const current = this.list();
      const next = moveWorkspace(current, id, before);
      if (!next) return false;
      if (next !== current) await this.#persist(next);
      return true;
    });
  }

  #write<T>(change: () => Promise<T>): Promise<T> {
    const write = this.#writing.then(change);
    this.#writing = write.catch(() => undefined);
    return write;
  }

  async #persist(repos: readonly RepoEntry[]): Promise<void> {
    await writeJsonAtomic(this.#path, { format: NODE_LOCAL_FORMAT_VERSION, repos });
    this.#byId = new Map(repos.map((repo) => [repo.id, repo]));
  }
}
