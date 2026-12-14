// A stand-in for the window's IndexedDB, as much of it as the cache uses (cache-idb.ts): databases by name with
// a version, stores of key → value, requests answered a turn later, transactions that complete after their
// requests, `versionchange` for open connections when a database is deleted, and the errors the cache handles
// (`VersionError`, a failed open, `InvalidStateError` on a closed connection). No timers: everything rides on
// microtasks and setImmediate.

import type { IdbFactory } from "../src/renderer/src/data/cache-idb";

type Handler = ((event: never) => unknown) | null;
type Stores = Map<string, Map<string, unknown>>;

class Req<T> {
  result = undefined as T;
  error: DOMException | null = null;
  onsuccess: Handler = null;
  onerror: Handler = null;
  onupgradeneeded: Handler = null;

  succeed(result: T): void {
    this.result = result;
    queueMicrotask(() => (this.onsuccess as (() => void) | null)?.());
  }

  fail(error: DOMException): void {
    this.error = error;
    queueMicrotask(() => (this.onerror as (() => void) | null)?.());
  }
}

class Tx {
  readonly error: DOMException | null = null;
  oncomplete: Handler = null;
  onerror: Handler = null;
  onabort: Handler = null;
  readonly #stores: Stores;

  constructor(stores: Stores) {
    this.#stores = stores;
    setImmediate(() => (this.oncomplete as (() => void) | null)?.());
  }

  objectStore(name: string) {
    const store = this.#stores.get(name);
    if (!store) throw new DOMException(`no store ${name}`, "NotFoundError");
    const answer = <T>(value: T) => {
      const r = new Req<T>();
      r.succeed(value);
      return r;
    };
    return {
      getAllKeys: () => answer([...store.keys()]),
      getAll: () => answer([...store.values()].map((v) => structuredClone(v))),
      put: (value: unknown, key: string) => answer(store.set(key, structuredClone(value))),
      delete: (key: string) => answer(store.delete(key)),
      clear: () => answer(store.clear()),
    };
  }
}

class Conn {
  closed = false;
  onversionchange: Handler = null;
  readonly name: string;
  readonly #db: { stores: Stores };

  constructor(name: string, db: { stores: Stores }) {
    this.name = name;
    this.#db = db;
  }

  get objectStoreNames(): Iterable<string> {
    return [...this.#db.stores.keys()];
  }

  createObjectStore(name: string): void {
    this.#db.stores.set(name, new Map());
  }

  deleteObjectStore(name: string): void {
    this.#db.stores.delete(name);
  }

  transaction(_stores: string[], _mode: "readonly" | "readwrite"): Tx {
    if (this.closed) throw new DOMException("the connection is closed", "InvalidStateError");
    return new Tx(this.#db.stores);
  }

  close(): void {
    this.closed = true;
  }
}

/** IndexedDB in memory; `failOpens` makes that many next opens fail. */
export class IdbStub implements IdbFactory {
  readonly databases = new Map<string, { version: number; stores: Stores }>();
  readonly connections: Conn[] = [];
  opens = 0;
  failOpens = 0;

  open(name: string, version: number) {
    this.opens++;
    const request = new Req<Conn>();
    if (this.failOpens > 0) {
      this.failOpens--;
      request.fail(new DOMException("could not open", "UnknownError"));
      return request;
    }
    const existing = this.databases.get(name);
    if (existing && existing.version > version) {
      request.fail(new DOMException(`version ${existing.version} is newer`, "VersionError"));
      return request;
    }
    const db = existing ?? { version: 0, stores: new Map() };
    this.databases.set(name, db);
    const conn = new Conn(name, db);
    this.connections.push(conn);
    request.result = conn;
    queueMicrotask(() => {
      if (db.version < version) {
        db.version = version;
        (request.onupgradeneeded as (() => void) | null)?.();
      }
      request.succeed(conn);
    });
    return request;
  }

  deleteDatabase(name: string) {
    for (const conn of this.connections) if (conn.name === name && !conn.closed) (conn.onversionchange as (() => void) | null)?.();
    this.databases.delete(name);
    const request = new Req<unknown>();
    request.succeed(undefined);
    return request;
  }

  /** A database of `version` with these stores, as an App of another layout left it. */
  seed(name: string, version: number, stores: Record<string, Record<string, unknown>>): void {
    this.databases.set(name, { version, stores: new Map(Object.entries(stores).map(([k, v]) => [k, new Map(Object.entries(v))])) });
  }
}
