import { expect, test } from "bun:test";
import { HubClient, HubDialError, HubUnreachable } from "../../src/node/hub-link/hub-client.js";
import { DirectRecovery } from "../../src/ops/routes.js";
import type { NodeDownloadRequest, NodeDownloadResponse, NodeUploadRequest } from "../../src/platform/http.js";
import type { WsConnection, WsDialOptions } from "../../src/platform/socket.js";
import { HUB_DOWNLOAD_RETRY_MS, HUB_DOWNLOAD_STALL_MS, RELAY_DELAY_MS } from "../../src/shared/constants.js";
import { runDetached } from "../../src/shared/detached.js";
import { createLogger } from "../../src/shared/log.js";
import { createFakeWsPair, FakeClock, FakeScheduler, flushMicrotasks } from "./helpers.js";

const relay = "203.0.113.7:22013";
const lan = "192.168.1.9:47600";
const virtual = "192.168.97.0:47600";
const pin = "pin";

interface Dial {
  readonly options: WsDialOptions;
  /** The far end, once the address answered. */
  answer(): ReturnType<typeof createFakeWsPair>["server"];
  fail(code: string): void;
}

function fixture() {
  const clock = new FakeClock();
  const scheduler = new FakeScheduler(clock);
  const dials = new Map<string, Dial>();
  const lines: { event: string; [key: string]: unknown }[] = [];
  const gets: NodeDownloadRequest[] = [];
  const puts: NodeUploadRequest[] = [];
  const replies: ((request: NodeDownloadRequest) => NodeDownloadResponse)[] = [];
  const identity = {
    current: { format: 1 as const, device_id: "d1", host_id: "h1", credential: "node-cred", hub: { id: "hub", addrs: [relay, lan], fingerprint: pin } },
  };
  const hub = new HubClient({
    identity,
    clock,
    scheduler,
    log: createLogger({ now: () => clock.now(), write: (line) => lines.push(JSON.parse(line)) }),
    dialer: {
      dial: (options) =>
        new Promise<WsConnection>((resolve, reject) => {
          const pair = createFakeWsPair(options);
          dials.set(new URL(options.url).host, {
            options,
            answer: () => {
              resolve(pair.client);
              return pair.server;
            },
            fail: (code) => reject(Object.assign(new Error(code), { code })),
          });
        }),
    },
    http: {
      async download(request) {
        gets.push(request);
        const reply = replies.shift();
        if (!reply) throw new Error("no reply planned");
        return reply(request);
      },
      async upload(request) {
        puts.push(request);
        return { ok: true, status: 200 };
      },
    },
  });
  const dialed = (addr: string) => {
    const dial = dials.get(addr);
    if (!dial) throw new Error(`${addr} was not tried`);
    return dial;
  };
  /** Connects with every address tried and `addr` the one that answers. */
  const settle = async (addr: string) => {
    dials.clear();
    const connecting = hub.connect([relay, lan], pin);
    dialed(addr).answer();
    await connecting;
  };
  return { hub, scheduler, dials, dialed, settle, gets, puts, replies, lines, identity };
}

const broken = (request: NodeDownloadRequest, ...chunks: string[]): never => {
  for (const chunk of chunks) request.partial?.push(Buffer.from(chunk));
  throw Object.assign(new Error("reset"), { code: "ECONNRESET" });
};
const complete = (request: NodeDownloadRequest, rest: string): NodeDownloadResponse => {
  request.partial?.push(Buffer.from(rest));
  return { ok: true, status: 206, bytes: request.partial?.bytes() ?? new Uint8Array() };
};

test("all addresses are tried at once, the first to answer is kept and the others are given up", async () => {
  const { hub, dials, dialed } = fixture();
  const connecting = hub.connect([relay, lan, virtual], pin);
  expect([...dials.keys()]).toEqual([relay, lan, virtual]);
  expect(dialed(lan).options).toMatchObject({ url: `wss://${lan}/node`, bearerToken: "node-cred", fingerprint: pin });
  dialed(virtual).fail("ECONNREFUSED");
  dialed(lan).answer();
  await connecting;
  expect(hub.addr).toBe(lan);
  expect(dialed(lan).options.signal?.aborted).toBe(false);
  expect(dialed(relay).options.signal?.aborted).toBe(true);

  // An answer that was already on its way is closed and changes nothing.
  let closed = false;
  dialed(relay)
    .answer()
    .onClose(() => {
      closed = true;
    });
  await flushMicrotasks();
  expect(closed).toBe(true);
  expect(hub.addr).toBe(lan);
});

test("links, uploads and downloads go to the address of the control connection, without trying any other", async () => {
  const { hub, dials, dialed, settle, gets, puts, replies } = fixture();
  await settle(lan);
  dials.clear();
  const link = hub.dial("/node/link/l%201");
  dialed(lan).answer();
  await link;
  expect(dialed(lan).options).toMatchObject({ url: `wss://${lan}/node/link/l%201`, bearerToken: "node-cred", fingerprint: pin });
  await hub.upload("/node/files/uploads?name=a+b", {
    size: 1,
    body: (async function* () {
      yield new Uint8Array(1);
    })(),
  });
  expect(puts[0]).toMatchObject({ url: `https://${lan}/node/files/uploads?name=a+b`, bearerToken: "node-cred", fingerprint: pin });
  replies.push(() => ({ ok: true, status: 200 }));
  await hub.download("/node/files/r1");
  expect(gets).toEqual([{ url: `https://${lan}/node/files/r1`, bearerToken: "node-cred", fingerprint: pin }]);
  expect([...dials.keys()]).toEqual([lan]);

  // The next connection decides anew; everything follows it.
  await settle(relay);
  replies.push(() => ({ ok: true, status: 200 }));
  await hub.download("/releases/x", { anonymous: true });
  expect(gets.at(-1)).toEqual({ url: `https://${relay}/releases/x`, fingerprint: pin });
});

test("without an address nothing is sent, and a failed connection says how each address failed", async () => {
  const { hub, dialed, gets, settle } = fixture();
  await expect(hub.download("/x")).rejects.toBeInstanceOf(HubUnreachable);
  await expect(hub.dial("/x")).rejects.toBeInstanceOf(HubUnreachable);
  expect(gets).toEqual([]);
  await settle(lan);
  const connecting = hub.connect([relay, lan], pin).catch((error: unknown) => error);
  dialed(relay).fail("ECONNRESET");
  dialed(lan).fail("EHOSTUNREACH");
  const error = await connecting;
  if (!(error instanceof HubDialError)) throw new Error("expected a dial error");
  expect(error.failures).toEqual({ [relay]: "ECONNRESET", [lan]: "EHOSTUNREACH" });
  // What is still under way may go on where the last connection was.
  expect(hub.addr).toBe(lan);
});

test("a broken download goes on where it stopped, at the address of that moment", async () => {
  const { hub, scheduler, settle, gets, replies, lines } = fixture();
  await settle(relay);
  const asked: number[] = [];
  const at = (reply: (request: NodeDownloadRequest) => NodeDownloadResponse) => (request: NodeDownloadRequest) => {
    asked.push(request.partial?.size ?? -1);
    return reply(request);
  };
  replies.push(
    at((request) => broken(request, "ab", "cd")),
    at((request) => broken(request)),
    at((request) => complete(request, "ef")),
  );
  const download = hub.download("/releases/x", { anonymous: true, resume: true });
  await flushMicrotasks();
  await settle(lan);
  await scheduler.advanceBy(HUB_DOWNLOAD_RETRY_MS);
  await scheduler.advanceBy(HUB_DOWNLOAD_RETRY_MS);
  const { bytes } = await download;
  expect(Buffer.from(bytes ?? []).toString()).toBe("abcdef");
  expect(asked).toEqual([0, 4, 4]);
  expect(gets.map(({ url }) => new URL(url).host)).toEqual([relay, lan, lan]);
  expect(lines.filter(({ event }) => event === "hub_download_broken")).toMatchObject([
    { addr: relay, received: 4, retry: true, code: "ECONNRESET" },
    { addr: lan, received: 4, retry: true, code: "ECONNRESET" },
  ]);
});

test("a download fails after a long time without a new byte, and at once when it cannot go on", async () => {
  const { hub, scheduler, settle, gets, replies } = fixture();
  await settle(relay);
  const attempts = HUB_DOWNLOAD_STALL_MS / HUB_DOWNLOAD_RETRY_MS;
  replies.push((request) => broken(request, "ab"));
  for (let i = 0; i < attempts; i++) replies.push((request) => broken(request));
  const download = hub.download("/releases/x", { resume: true }).catch((error: unknown) => error);
  await flushMicrotasks();
  await scheduler.advanceBy(HUB_DOWNLOAD_STALL_MS);
  expect(await download).toMatchObject({ code: "ECONNRESET" });
  expect(gets).toHaveLength(attempts + 1);

  // A hub that begins the file anew each time gets no further either.
  const again = (request: NodeDownloadRequest) => {
    request.partial?.clear();
    return broken(request, "ab");
  };
  for (let i = 0; i <= attempts; i++) replies.push(again);
  const restarted = hub.download("/releases/x", { resume: true }).catch((error: unknown) => error);
  await flushMicrotasks();
  await scheduler.advanceBy(HUB_DOWNLOAD_STALL_MS);
  expect(await restarted).toMatchObject({ code: "ECONNRESET" });
  gets.length = 0;

  replies.push((request) => broken(request));
  await expect(hub.download("/node/files/r1")).rejects.toMatchObject({ code: "ECONNRESET" });
  expect(gets).toHaveLength(1);
});

test("an address may be a name, IPv6 or a whole URL", async () => {
  const { hub, dials } = fixture();
  hub.connect(["hub.local:47600", "[::1]:47600", "https://hub.example:1", "ws://127.0.0.1:2"], pin).catch(() => undefined);
  expect([...dials.values()].map(({ options }) => options.url)).toEqual(["wss://hub.local:47600/node", "wss://[::1]:47600/node", "wss://hub.example:1/node", "ws://127.0.0.1:2/node"]);
  for (const dial of dials.values()) dial.fail("ECONNREFUSED");
});

test("direct addresses delay the relay until failure or timeout", async () => {
  for (const reason of ["failure", "timeout", "late"]) {
    const { hub, dials, dialed, scheduler, identity } = fixture();
    const addrs = [lan, virtual, relay];
    Object.assign(identity.current.hub, { relay_addr: relay, addrs });
    const connected = hub.connect(addrs, pin);
    dialed(virtual).fail("ECONNREFUSED");
    await flushMicrotasks();
    expect([...dials.keys()]).toEqual([lan, virtual]);
    if (reason === "failure") {
      dialed(lan).fail("ECONNREFUSED");
      await flushMicrotasks();
    } else {
      await scheduler.advanceBy(RELAY_DELAY_MS - 1);
      expect(dials.has(relay)).toBe(false);
      await scheduler.advanceBy(1);
    }
    expect(dials.has(relay)).toBe(true);
    const winner = reason === "late" ? lan : relay;
    dialed(winner).answer();
    await connected;
    expect(hub.addr).toBe(winner);
    expect(scheduler.pendingCount()).toBe(0);
  }
});

test("a retired route is used only if the new addresses all fail", async () => {
  const { hub, dials, dialed, identity } = fixture();
  Object.assign(identity.current.hub, { fallback: virtual });
  const connected = hub.connect([lan, relay], pin);
  expect(dials.has(virtual)).toBe(false);
  dialed(lan).fail("ECONNREFUSED");
  dialed(relay).fail("ECONNREFUSED");
  await flushMicrotasks();
  dialed(virtual).answer();
  await connected;
  expect(hub.addr).toBe(virtual);
});

test("direct recovery reports reconnect errors but treats an unreachable address as a missed probe", async () => {
  const { hub } = fixture();
  const errors: unknown[] = [];
  const failure = new Error("reconnect failed");
  const policy = new DirectRecovery(
    hub.recovery.clock,
    () => {
      throw failure;
    },
    (task, promise) => runDetached(task, promise, (name, error) => errors.push({ name, error })),
  );
  policy.watch("offline", [lan], async () => {
    throw new Error("unreachable");
  });
  policy.changed();
  await flushMicrotasks();
  expect(errors).toEqual([]);
  policy.watch("online", [lan], async () => undefined);
  policy.changed();
  await flushMicrotasks();
  expect(errors).toEqual([{ name: "direct_probe", error: failure }]);
});

test("only one bounded probe at a time, with increasing cooldown after a short-lived return", async () => {
  const { hub, scheduler } = fixture();
  let count = 0;
  const signals: AbortSignal[] = [];
  const policy = new DirectRecovery(
    hub.recovery.clock,
    () => {
      count++;
    },
    runDetached,
  );
  policy.watch("slow", [lan], async (_, signal) => {
    signals.push(signal);
    await Promise.withResolvers<void>().promise;
  });
  policy.changed();
  policy.changed();
  await scheduler.advanceBy(RELAY_DELAY_MS);
  expect(signals.length).toBe(1);
  expect(signals[0]?.aborted).toBe(true);
  for (const ms of [30_000, 60_000, 120_000, 240_000, 300_000, 300_000]) {
    policy.watch("relay", [lan], async () => undefined);
    const before = count;
    await scheduler.advanceBy(ms - 1);
    expect(count).toBe(before);
    await scheduler.advanceBy(1);
    expect(count).toBe(before + 1);
  }
  await scheduler.advanceBy(120_000);
  policy.watch("relay", [lan], async () => undefined);
  policy.changed();
  await flushMicrotasks();
  expect(count).toBe(7);
});
