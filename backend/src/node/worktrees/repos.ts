// Persistent registry of local workspace directories (`~/.cove/node/repos.json`, format 1, mode 0600).
// Worktrees themselves are read live via `git worktree list`, never cached here.
import { basename, dirname, resolve } from "node:path";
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
  readonly #topicsDir: string | undefined;
  readonly #platform: NodeJS.Platform;
  #writing: Promise<unknown> = Promise.resolve();
  #byId = new Map<string, RepoEntry>();

  constructor(options: { readonly path: string; readonly clock: Clock; readonly generateId: () => string; readonly topicsDir?: string; readonly platform?: NodeJS.Platform }) {
    this.#path = options.path;
    this.#topicsDir = options.topicsDir;
    this.#clock = options.clock;
    this.#generateId = options.generateId;
    this.#platform = options.platform ?? process.platform;
  }

  load(): Promise<void> {
    return this.#write(async () => {
      const res = await readJsonFile(this.#path, ReposFileSchema);
      if (!res.ok && res.kind !== "missing") throw new Error(res.message);
      const { projects, homes } = this.#split(res.ok ? res.value.repos : []);
      this.#byId = new Map([...projects, ...homes].map((repo) => [repo.id, repo]));
    });
  }

  /** Both the registry and the scanner use physical paths, including when the user home is a symlink. */
  homeTopic(path: string): string | undefined {
    return this.#topicsDir && samePathFor(this.#platform, dirname(path), this.#topicsDir) ? basename(path) : undefined;
  }

  #split(entries: readonly RepoEntry[]) {
    const projects: RepoEntry[] = [];
    const homes: RepoEntry[] = [];
    for (const entry of entries) (this.homeTopic(entry.path) ? homes : projects).push(entry);
    return { projects, homes };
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
      const { projects, homes } = this.#split([...next.values()]);
      await this.#persist([...projects, ...homes]);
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
      const { projects, homes } = this.#split(this.list());
      const next = moveWorkspace(projects, id, before);
      if (!next) return false;
      if (next !== projects) await this.#persist([...next, ...homes]);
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
