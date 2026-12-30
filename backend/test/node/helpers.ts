// Test doubles for fake clock, deterministic timer scheduler, in-memory Unix sockets, and in-memory WebSocket pairs.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { FileWorkLimiter } from "../../src/node/fs/limiter.js";
import type { PathPolicy } from "../../src/node/fs/policy.js";
import type { HubClient } from "../../src/node/hub-link/hub-client.js";
import type { Clock, Scheduler, TimerHandle } from "../../src/platform/clock.js";
import type { NodeHttpClient } from "../../src/platform/http.js";
import type { UnixLineConnection, UnixLineServer, UnixSocketTransport, WsConnection, WsDialer, WsDialOptions } from "../../src/platform/socket.js";
import { noopLogger } from "../../src/shared/log.js";

/** An executable path for hook installation and launch requests handled by the fake host. */
export function createFixtureCove(dir: string): string {
  const path = join(dir, "cove");
  writeFileSync(path, "", { mode: 0o755 });
  return path;
}

export class FakeClock implements Clock {
  #nowMs: number;

  constructor(initialMs = Date.UTC(2026, 11, 7, 12, 0, 0)) {
    this.#nowMs = initialMs;
  }

  now(): number {
    return this.#nowMs;
  }

  advance(deltaMs: number): void {
    this.#nowMs += deltaMs;
  }

  set(nowMs: number): void {
    this.#nowMs = nowMs;
  }
}

interface ScheduledTask {
  readonly id: number;
  readonly fn: () => void;
  readonly intervalMs?: number;
  dueAt: number;
  cancelled: boolean;
}

export class FakeScheduler implements Scheduler {
  readonly clock: FakeClock;
  #nextId = 1;
  readonly #tasks: ScheduledTask[] = [];

  constructor(clock: FakeClock) {
    this.clock = clock;
  }

  scheduleOnce(fn: () => void, delayMs: number): TimerHandle {
    const task: ScheduledTask = {
      id: this.#nextId++,
      fn,
      dueAt: this.clock.now() + Math.max(0, delayMs),
      cancelled: false,
    };
    this.#tasks.push(task);
    return {
      cancel: () => {
        task.cancelled = true;
      },
    };
  }

  scheduleEvery(fn: () => void, intervalMs: number): TimerHandle {
    const step = Math.max(1, intervalMs);
    const task: ScheduledTask = {
      id: this.#nextId++,
      fn,
      intervalMs: step,
      dueAt: this.clock.now() + step,
      cancelled: false,
    };
    this.#tasks.push(task);
    return {
      cancel: () => {
        task.cancelled = true;
      },
    };
  }

  /** Advances the fake clock by `deltaMs`, firing every due timer in chronological order. */
  async advanceBy(deltaMs: number): Promise<void> {
    const target = this.clock.now() + deltaMs;
    for (;;) {
      const next = this.#tasks.filter((t) => !t.cancelled && t.dueAt <= target).sort((a, b) => a.dueAt - b.dueAt || a.id - b.id)[0];
      if (!next) break;
      this.clock.set(next.dueAt);
      if (next.intervalMs !== undefined) {
        next.dueAt += next.intervalMs;
      } else {
        next.cancelled = true;
      }
      next.fn();
      await flushMicrotasks();
    }
    this.clock.set(target);
    await flushMicrotasks();
  }

  /** Number of active (non-cancelled) timers. */
  pendingCount(): number {
    return this.#tasks.filter((t) => !t.cancelled).length;
  }
}

export function createBrowseOptions(policy: PathPolicy) {
  const clock = new FakeClock();
  const scheduler = new FakeScheduler(clock);
  return { policy, scheduler, work: new FileWorkLimiter(clock, scheduler, noopLogger) };
}

export async function flushMicrotasks(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await Promise.resolve();
  }
}

// ------------------------------------------------------------------ in-memory Unix line transport

const noop = (): void => undefined;

function createLinePair(): [UnixLineConnection, UnixLineConnection] {
  const aLines = new Set<(line: string) => void>();
  const bLines = new Set<(line: string) => void>();
  const aCloses = new Set<() => void>();
  const bCloses = new Set<() => void>();
  let closed = false;

  const closeBoth = () => {
    if (closed) return;
    closed = true;
    for (const listener of aCloses) listener();
    for (const listener of bCloses) listener();
  };

  const a: UnixLineConnection = {
    sendLine(line) {
      if (closed) return;
      for (const listener of bLines) listener(line);
    },
    close: closeBoth,
    onLine(listener) {
      aLines.add(listener);
      return () => {
        aLines.delete(listener);
      };
    },
    onClose(listener) {
      if (closed) {
        listener();
        return noop;
      }
      aCloses.add(listener);
      return () => {
        aCloses.delete(listener);
      };
    },
  };

  const b: UnixLineConnection = {
    sendLine(line) {
      if (closed) return;
      for (const listener of aLines) listener(line);
    },
    close: closeBoth,
    onLine(listener) {
      bLines.add(listener);
      return () => {
        bLines.delete(listener);
      };
    },
    onClose(listener) {
      if (closed) {
        listener();
        return noop;
      }
      bCloses.add(listener);
      return () => {
        bCloses.delete(listener);
      };
    },
  };

  return [a, b];
}

export class FakeUnixTransport implements UnixSocketTransport {
  readonly #servers = new Map<string, (conn: UnixLineConnection) => void>();

  async listen(path: string, onConnection: (conn: UnixLineConnection) => void): Promise<UnixLineServer> {
    this.#servers.set(path, onConnection);
    return {
      path,
      stop: async () => {
        this.#servers.delete(path);
      },
    };
  }

  async connect(path: string): Promise<UnixLineConnection> {
    const handler = this.#servers.get(path);
    if (!handler) throw new Error(`ENOENT: no fake unix socket at ${path}`);
    const [client, server] = createLinePair();
    handler(server);
    return client;
  }

  hasServer(path: string): boolean {
    return this.#servers.has(path);
  }
}

// ------------------------------------------------------------------ in-memory WebSocket pair

export interface FakeWsPeer {
  readonly client: WsConnection;
  readonly server: WsConnection;
  readonly options: WsDialOptions;
}

export function createFakeWsPair(options: WsDialOptions): FakeWsPeer {
  const clientText = new Set<(text: string) => void>();
  const serverText = new Set<(text: string) => void>();
  const clientBinary = new Set<(bytes: Uint8Array) => void>();
  const serverBinary = new Set<(bytes: Uint8Array) => void>();
  const clientClose = new Set<(info: { code?: number; reason?: string }) => void>();
  const serverClose = new Set<(info: { code?: number; reason?: string }) => void>();
  let closed = false;

  const closeBoth = (code?: number, reason?: string) => {
    if (closed) return;
    closed = true;
    const info = { ...(code === undefined ? {} : { code }), ...(reason === undefined ? {} : { reason }) };
    for (const listener of clientClose) listener(info);
    for (const listener of serverClose) listener(info);
  };

  const client: WsConnection = {
    sendText(text) {
      if (closed) return;
      for (const listener of serverText) listener(text);
    },
    sendBinary(bytes) {
      if (closed) return;
      const copy = new Uint8Array(bytes);
      for (const listener of serverBinary) listener(copy);
    },
    close: closeBoth,
    onText(listener) {
      clientText.add(listener);
      return () => {
        clientText.delete(listener);
      };
    },
    onBinary(listener) {
      clientBinary.add(listener);
      return () => {
        clientBinary.delete(listener);
      };
    },
    onClose(listener) {
      if (closed) {
        listener({});
        return noop;
      }
      clientClose.add(listener);
      return () => {
        clientClose.delete(listener);
      };
    },
  };

  const server: WsConnection = {
    sendText(text) {
      if (closed) return;
      for (const listener of clientText) listener(text);
    },
    sendBinary(bytes) {
      if (closed) return;
      const copy = new Uint8Array(bytes);
      for (const listener of clientBinary) listener(copy);
    },
    close: closeBoth,
    onText(listener) {
      serverText.add(listener);
      return () => {
        serverText.delete(listener);
      };
    },
    onBinary(listener) {
      serverBinary.add(listener);
      return () => {
        serverBinary.delete(listener);
      };
    },
    onClose(listener) {
      if (closed) {
        listener({});
        return noop;
      }
      serverClose.add(listener);
      return () => {
        serverClose.delete(listener);
      };
    },
  };

  return { client, server, options };
}

export class FakeWsDialer implements WsDialer {
  readonly history: FakeWsPeer[] = [];
  #handler: (options: WsDialOptions) => Promise<WsConnection> | WsConnection;

  constructor(handler?: (options: WsDialOptions) => Promise<WsConnection> | WsConnection) {
    this.#handler =
      handler ??
      ((options) => {
        const pair = createFakeWsPair(options);
        this.history.push(pair);
        return pair.client;
      });
  }

  setHandler(handler: (options: WsDialOptions) => Promise<WsConnection> | WsConnection): void {
    this.#handler = handler;
  }

  async dial(options: WsDialOptions): Promise<WsConnection> {
    return this.#handler(options);
  }
}

/** What the parts that use the hub are given, already at `addr`; `http` sees the requests that would go there. */
export function hubAt(http: NodeHttpClient, { addr = "hub.local:47600", bearerToken = "node-tok", fingerprint = "fp-1" } = {}): Pick<HubClient, "addr" | "download" | "upload"> {
  const url = (path: string) => `https://${addr}${path}`;
  return {
    addr,
    download: (path, options) => http.download({ url: url(path), fingerprint, ...(!options?.anonymous && { bearerToken }) }),
    upload: (path, request) => http.upload?.({ ...request, url: url(path), bearerToken, fingerprint }) ?? Promise.reject(new Error("no upload expected")),
  };
}

/** Before the first connection: there is no address, and nothing may be sent. */
export const noHub: Pick<HubClient, "addr" | "download" | "upload"> = {
  addr: undefined,
  download: () => Promise.reject(new Error("no download expected")),
  upload: () => Promise.reject(new Error("no upload expected")),
};
