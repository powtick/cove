// The local cache of one domain, one per hub id (docs/architecture/boundary.md, client storage): what was
// last seen of the lists, with the cursor each was read up to, so the window opens on it at once and with no
// hub at all, and subscribing again picks up exactly after it. Items and their cursor are written in one
// transaction: a cache is never ahead of or behind its own cursor. Writes are gathered for a moment.

import { type Cursor, CursorSchema } from "@agent-bridge/protocol";
import { CoveSessionSchema, CoveTaskSchema, CoveWorkspaceSchema, DeviceSchema, DomainSchema, HelloResultSchema, InboxEntrySchema, SessionTopicSchema } from "@cove/backend/ops";
import * as z from "zod";
import { runDetached } from "../../../shared/detached";
import type { Hello } from "./link";
import type { CachedTopic, Change, DomainData } from "./sync";
import { CACHED, EMPTY } from "./sync";

/** What is kept: the data without the live samples, and the last hello from that hub. */
export interface Cached {
  readonly data: DomainData;
  readonly hello: Hello | undefined;
}

/** One topic's write: everything (`all`), or some keys; with the cursor that goes with it (none: the kept one goes too). */
export interface TopicWrite {
  readonly topic: CachedTopic;
  readonly all?: Readonly<Record<string, unknown>> | undefined;
  readonly upserts: readonly (readonly [string, unknown])[];
  readonly removes: readonly string[];
  readonly cursor: Cursor | undefined;
}

/** Where a domain's cache lives: IndexedDB in the window (cache-idb.ts), a map in tests. */
export interface CacheBackend {
  /** What is kept, or null when nothing is (or it was another version's, which is dropped). */
  load(): Promise<Cached | null>;
  write(topics: readonly TopicWrite[], hello: Hello | undefined): Promise<void>;
  /** Deletes it all: the credential was revoked, or the domain left. */
  drop(): Promise<void>;
}

/** The key and value of each item of a topic as the backend stores them. */
export const TOPIC_FIELD = { sessions: "sessions", devices: "devices", worktrees: "workspaces", tasks: "tasks", session_topics: "topics", inbox: "inbox", domain: "domain" } as const satisfies Record<
  CachedTopic,
  keyof DomainData
>;

/** The items of `topic` in `data`, by key (the domain is one item under its own name). */
export function itemsOf(data: DomainData, topic: CachedTopic): Readonly<Record<string, unknown>> {
  if (topic === "domain") return { ...(data.domain && { domain: data.domain }) };
  return data[TOPIC_FIELD[topic]];
}

/** What a backend keeps, as it reads it back. */
export interface Stored {
  readonly items: Partial<Record<CachedTopic, Readonly<Record<string, unknown>>>>;
  readonly cursors: Readonly<Record<string, unknown>>;
  readonly hello: unknown;
}

const StoredSchema = z.object({
  items: z.object({
    sessions: z.record(z.string(), CoveSessionSchema).default({}),
    devices: z.record(z.string(), DeviceSchema).default({}),
    worktrees: z.record(z.string(), CoveWorkspaceSchema).default({}),
    tasks: z.record(z.string(), CoveTaskSchema).default({}),
    session_topics: z.record(z.string(), SessionTopicSchema).default({}),
    inbox: z.record(z.string(), InboxEntrySchema).default({}),
    domain: z.object({ domain: DomainSchema.optional() }).default({}),
  }),
  cursors: z.partialRecord(z.enum(CACHED), CursorSchema),
  hello: HelloResultSchema.optional(),
});

/**
 * What was kept, read back as the contract has it. Anything else (written by another build, or damaged) is
 * null: the cache is then dropped and the lists read again.
 */
export function cachedOf(stored: Stored): Cached | null {
  const parsed = StoredSchema.safeParse(stored);
  if (!parsed.success) return null;
  const { items, cursors, hello } = parsed.data;
  const kept = Object.fromEntries(CACHED.flatMap((t) => (cursors[t] ? [[t, cursors[t]]] : [])));
  return {
    data: {
      ...EMPTY,
      sessions: items.sessions,
      devices: items.devices,
      workspaces: items.worktrees,
      tasks: items.tasks,
      topics: items.session_topics,
      inbox: items.inbox,
      domain: items.domain.domain,
      cursors: kept,
    },
    hello,
  };
}

/** How long writes are gathered before they go to the backend. */
export const FLUSH_MS = 500;

/** The longest wait before writing again after writes kept failing (each failure doubles it from FLUSH_MS). */
export const RETRY_MAX_MS = 60_000;

/**
 * The cache of a domain as the store feeds it: `note` what changed, and a moment later one write carries the
 * current items of every touched key and the topics' cursors.
 */
export class DomainCache {
  readonly #backend: CacheBackend;
  readonly #after: (ms: number, fn: () => void) => () => void;
  readonly #current: () => { data: DomainData; hello: Hello | undefined };
  readonly #dirty = new Map<CachedTopic, { all: boolean; keys: Set<string> }>();
  #helloDirty = false;
  #timer: (() => void) | undefined;
  #writing: Promise<void> = Promise.resolve();
  #dropped = false;
  /** Stopped for good (the window goes, or the cache is dropped): nothing more is gathered. */
  #stopped = false;
  /** Failed writes since the last one that went through. */
  #failures = 0;

  constructor(backend: CacheBackend, after: (ms: number, fn: () => void) => () => void, current: () => { data: DomainData; hello: Hello | undefined }) {
    this.#backend = backend;
    this.#after = after;
    this.#current = current;
  }

  load(): Promise<Cached | null> {
    return this.#backend.load();
  }

  note(changes: readonly Change[], hello = false): void {
    if (this.#dropped || this.#stopped) return;
    for (const change of changes) {
      if (change.topic === "services" || change.topic === "plugins") continue;
      const dirty = this.#dirty.get(change.topic) ?? { all: false, keys: new Set<string>() };
      if ("replace" in change) dirty.all = true;
      else for (const key of [...change.upserts, ...change.removes]) dirty.keys.add(key);
      this.#dirty.set(change.topic, dirty);
    }
    this.#helloDirty ||= hello;
    if ((this.#dirty.size > 0 || this.#helloDirty) && !this.#timer) {
      const wait = Math.min(FLUSH_MS * 2 ** this.#failures, RETRY_MAX_MS);
      this.#timer = this.#after(wait, () => runDetached("cache.flush", this.flush()));
    }
  }

  /**
   * Nothing more is gathered or written, even after a write in flight fails (what is noted is lost; the hub
   * has it, and what is on disk stays consistent with its own cursors). A write already gathered still goes.
   */
  stop(): void {
    this.#stopped = true;
    this.#timer?.();
    this.#timer = undefined;
    this.#dirty.clear();
    this.#helloDirty = false;
  }

  /** Writes what was noted now; resolves when it is on disk. */
  flush(): Promise<void> {
    this.#timer?.();
    this.#timer = undefined;
    if (this.#dropped || this.#stopped || (this.#dirty.size === 0 && !this.#helloDirty)) return this.#writing;
    const { data, hello } = this.#current();
    const writes: TopicWrite[] = [...this.#dirty].map(([topic, dirty]) => {
      const items = itemsOf(data, topic);
      const keys = [...dirty.keys];
      return {
        topic,
        all: dirty.all ? items : undefined,
        upserts: dirty.all ? [] : keys.filter((k) => k in items).map((k) => [k, items[k]] as const),
        removes: dirty.all ? [] : keys.filter((k) => !(k in items)),
        cursor: data.cursors[topic],
      };
    });
    const withHello = this.#helloDirty ? hello : undefined;
    this.#dirty.clear();
    this.#helloDirty = false;
    const failures = this.#failures;
    this.#writing = this.#writing
      .catch(() => undefined)
      .then(async () => {
        // A write failed after this one was gathered: this one's cursors may be past what that one lacked,
        // so it does not go; the write of everything that failure asked for takes its place.
        if (this.#failures > failures || this.#dropped) return;
        try {
          await this.#backend.write(writes, withHello);
          this.#failures = 0;
        } catch (error) {
          // Nothing of it was written (one transaction): everything is written again, a while later each
          // time it fails, so the cache never holds a cursor past items it lacks.
          this.#failures += 1;
          this.note(
            CACHED.map((topic) => ({ topic, replace: true })),
            true,
          );
          throw error;
        }
      });
    return this.#writing;
  }

  /** Forgets everything, on disk too; nothing more is written. */
  async drop(): Promise<void> {
    this.#dropped = true;
    this.#timer?.();
    this.#timer = undefined;
    this.#dirty.clear();
    await this.#writing.catch(() => undefined);
    await this.#backend.drop();
  }
}

/** A backend in memory, with the same rules as IndexedDB's: for tests and the browser preview. */
export function memoryBackend(): CacheBackend & { stored(): Cached | null; writes: number } {
  let items: Partial<Record<CachedTopic, Record<string, unknown>>> = {};
  let cursors: Partial<Record<CachedTopic, Cursor>> = {};
  let hello: unknown;
  let any = false;
  const backend = {
    writes: 0,
    stored: (): Cached | null => (any ? cachedOf(structuredClone({ items, cursors, hello })) : null),
    load: async () => backend.stored(),
    write: async (topics: readonly TopicWrite[], next: Hello | undefined) => {
      backend.writes++;
      any = true;
      if (next) hello = next;
      for (const w of topics) {
        const kept = w.all ? { ...w.all } : { ...items[w.topic] };
        for (const [k, v] of w.upserts) kept[k] = v;
        for (const k of w.removes) delete kept[k];
        items = { ...items, [w.topic]: kept };
        if (w.cursor) cursors = { ...cursors, [w.topic]: w.cursor };
        else {
          const { [w.topic]: _gone, ...rest } = cursors;
          cursors = rest;
        }
      }
    },
    drop: async () => {
      items = {};
      cursors = {};
      hello = undefined;
      any = false;
    },
  };
  return backend;
}
