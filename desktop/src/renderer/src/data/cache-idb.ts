// The cache backend in the window: an IndexedDB database per hub id, `cove-<hub_id>` (boundary.md “What clients cache”), a store
// per topic plus the cursors and the last hello. Its layout is the client's own: a database of another
// layout version, or written for another `_cove` API version, is dropped and read again.

import { COVE_API_VERSION } from "@cove/backend/ops";
import { type CacheBackend, type Cached, cachedOf, type TopicWrite } from "./cache";
import type { Hello } from "./link";
import { CACHED, type CachedTopic } from "./sync";

/** The layout of the database; bumping it drops every cache. */
const LAYOUT = 1;
const CURSORS = "cursors";
const META = "meta";
const STORES = [...CACHED, CURSORS, META];

export const cacheName = (hubId: string) => `cove-${hubId}`;

// What of IndexedDB the cache uses: the window hands in its `indexedDB`, tests a stand-in.
type Handler = ((event: never) => unknown) | null;

interface IdbRequest<T> {
  readonly result: T;
  readonly error: DOMException | null;
  onsuccess: Handler;
  onerror: Handler;
}

interface IdbStore {
  getAllKeys(): IdbRequest<readonly unknown[]>;
  getAll(): IdbRequest<readonly unknown[]>;
  put(value: unknown, key: string): unknown;
  delete(key: string): unknown;
  clear(): unknown;
}

interface IdbTransaction {
  readonly error: DOMException | null;
  objectStore(name: string): IdbStore;
  oncomplete: Handler;
  onerror: Handler;
  onabort: Handler;
}

interface IdbDatabase {
  readonly objectStoreNames: Iterable<string>;
  createObjectStore(name: string): unknown;
  deleteObjectStore(name: string): void;
  transaction(stores: string[], mode: "readonly" | "readwrite"): IdbTransaction;
  close(): void;
  onversionchange: Handler;
}

export interface IdbFactory {
  open(name: string, version: number): IdbRequest<IdbDatabase> & { onupgradeneeded: Handler };
  deleteDatabase(name: string): IdbRequest<unknown>;
}

function done<T>(request: IdbRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function committed(tx: IdbTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error("aborted"));
  });
}

function openLayout(idb: IdbFactory, name: string, closed: () => void): Promise<IdbDatabase> {
  const request = idb.open(name, LAYOUT);
  request.onupgradeneeded = () => {
    const db = request.result;
    // Another layout: nothing of it is kept.
    for (const store of [...db.objectStoreNames]) db.deleteObjectStore(store);
    for (const store of STORES) db.createObjectStore(store);
  };
  return done(request).then((db) => {
    // Someone deleting or upgrading the database (another window, a drop) is not kept waiting; the next use opens it again.
    db.onversionchange = () => {
      db.close();
      closed();
    };
    return db;
  });
}

/** Opens the cache; one left by a newer layout (an App that was rolled back) is deleted and made anew. */
async function open(idb: IdbFactory, name: string, closed: () => void): Promise<IdbDatabase> {
  try {
    return await openLayout(idb, name, closed);
  } catch (error) {
    if (!(error instanceof DOMException) || error.name !== "VersionError") throw error;
    await done(idb.deleteDatabase(name));
    return openLayout(idb, name, closed);
  }
}

async function entries(store: IdbStore): Promise<Record<string, unknown>> {
  const [keys, values] = await Promise.all([done(store.getAllKeys()), done(store.getAll())]);
  return Object.fromEntries(keys.map((k, i) => [String(k), values[i]]));
}

/** One topic's items and cursor, in the write's transaction. */
function writeTopic(tx: IdbTransaction, w: TopicWrite): void {
  const store = tx.objectStore(w.topic);
  if (w.all) {
    store.clear();
    for (const [k, v] of Object.entries(w.all)) store.put(v, k);
  }
  for (const [k, v] of w.upserts) store.put(v, k);
  for (const k of w.removes) store.delete(k);
  // No cursor (the topic was reset and not read yet): the old one goes, never left over items it no longer matches.
  if (w.cursor) tx.objectStore(CURSORS).put(w.cursor, w.topic);
  else tx.objectStore(CURSORS).delete(w.topic);
}

/** The cache `name` in IndexedDB (`idb`: the window's `indexedDB`; tests hand in a stand-in). */
export function idbBackend(name: string, idb: IdbFactory): CacheBackend {
  let db: Promise<IdbDatabase> | undefined;
  const database = () => {
    if (db === undefined) {
      const opening = open(idb, name, () => {
        if (db === opening) db = undefined;
      });
      db = opening;
      // One that failed is not kept: the next use tries again.
      opening.catch(() => {
        if (db === opening) db = undefined;
      });
    }
    return db;
  };

  const clear = async () => {
    const tx = (await database()).transaction(STORES, "readwrite");
    for (const store of STORES) tx.objectStore(store).clear();
    await committed(tx);
  };

  return {
    async load(): Promise<Cached | null> {
      const tx = (await database()).transaction(STORES, "readonly");
      // Every read asked for at once, while the transaction is surely alive.
      const [meta, cursors, ...topics] = await Promise.all([entries(tx.objectStore(META)), entries(tx.objectStore(CURSORS)), ...CACHED.map((t) => entries(tx.objectStore(t)))]);
      if (meta?.api === undefined) return null;
      if (meta.api !== COVE_API_VERSION) {
        await clear();
        return null;
      }
      const items: Partial<Record<CachedTopic, Record<string, unknown>>> = Object.fromEntries(CACHED.map((t, i) => [t, topics[i] ?? {}]));
      const cached = cachedOf({ items, cursors: cursors ?? {}, hello: meta.hello });
      if (!cached) await clear();
      return cached;
    },

    async write(topics: readonly TopicWrite[], hello: Hello | undefined): Promise<void> {
      const tx = (await database()).transaction(STORES, "readwrite");
      const meta = tx.objectStore(META);
      meta.put(COVE_API_VERSION, "api");
      if (hello) meta.put(hello, "hello");
      for (const w of topics) writeTopic(tx, w);
      await committed(tx);
    },

    async drop(): Promise<void> {
      const opened = db;
      db = undefined;
      if (opened !== undefined) (await opened.catch(() => undefined))?.close();
      await done(idb.deleteDatabase(name));
    },
  };
}
