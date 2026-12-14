/** The driver keeps every store append in seq order, whatever order I/O completes in. */
import { expect, test } from "bun:test";
import echo from "@agent-bridge/adapter-echo";
import { Bridge, BridgeEngine, type BridgeNotice, type Store } from "@agent-bridge/bridge";
import { utf8Encode } from "@agent-bridge/protocol";

import { MemoryStore } from "../src/index.js";

const HOME = "/path/to/user";
const TOKEN = "t";
const path = `${HOME}/.echo/sessions/e-1.jsonl`;
const LINE = '{"type":"agent","id":"m1","text":"ready"}\n';

/** File reads that complete only when the test says so. */
function slowFs(content: string) {
  const pending: (() => void)[] = [];
  return {
    pending,
    fs: {
      read: (_p: string, offset: number, length: number) => new Promise<Uint8Array | undefined>((resolve) => pending.push(() => resolve(utf8Encode(content).slice(offset, offset + length)))),
      stat: async () => ({ size: utf8Encode(content).length }),
      write: async () => undefined,
    },
    /** Lets the driver run, completing reads as they are issued, until it goes quiet. */
    release: async () => {
      for (let quiet = 0; quiet < 5; ) {
        await new Promise((r) => setTimeout(r, 0));
        if (pending.length === 0) quiet++;
        else {
          quiet = 0;
          pending.shift()!();
        }
      }
    },
  };
}

function setup(store: Store, fs: ReturnType<typeof slowFs>["fs"]) {
  const notices: BridgeNotice[] = [];
  const bridge = new Bridge(new BridgeEngine({ server: { name: "t" }, hook_token: TOKEN, home: HOME, adapters: [echo], transcript_poll_ms: 0 }), {
    store,
    fs,
    clients: { send: () => undefined, close: () => undefined },
    terminals: { write: () => undefined, resize: () => undefined },
    clock: { now: () => 1_000 },
  });
  bridge.onEvent((n) => notices.push(n));
  const hook = (payload: object) => bridge.onHookHttp({ headers: { "X-ABP-Token": TOKEN, "X-ABP-Agent": "echo", "X-ABP-Session": "s1" }, body: utf8Encode(JSON.stringify(payload)) });
  return { bridge, notices, hook };
}

test("a product-authenticated hook stays with its open session and HTTP ingress requires a configured credential", async () => {
  const store = new MemoryStore();
  const bridge = new Bridge(new BridgeEngine({ server: { name: "test" }, home: HOME, adapters: [echo], transcript_poll_ms: 0 }), {
    store,
    fs: { read: async () => undefined, stat: async () => undefined, write: async () => undefined },
    clients: { send: () => undefined, close: () => undefined },
    clock: { now: () => 1_000 },
  });
  await bridge.openSession({ id: "s1", agent: "echo", source: "terminal", native_id: "e-1" });
  const body = utf8Encode(JSON.stringify({ event: "UserPromptSubmit", session_id: "e-1", prompt: "hello" }));
  for (const headers of [{}, { "X-ABP-Token": "unused" }]) {
    expect((await bridge.onHookHttp({ headers: { ...headers, "X-ABP-Agent": "echo", "X-ABP-Session": "s1" }, body })).status).toBe(401);
  }
  expect((await bridge.onSessionHook("missing", body)).status).toBe(404);
  expect(await store.readRaw("s1")).toHaveLength(0);
  expect((await bridge.onSessionHook("s1", body)).status).toBe(200);
  await bridge.idle();
  expect((await store.readRaw("s1")).map((r) => r.channel)).toEqual(["hook"]);
});

test("records from a slow file read are stored after what was numbered before them", async () => {
  const store = new MemoryStore();
  const slow = slowFs(LINE);
  const { bridge, notices, hook } = setup(store, slow.fs);
  await bridge.openSession({ id: "s1", agent: "echo", source: "terminal", native_id: "e-1", agent_version: "1.0.0" });
  await hook({ event: "SessionStart", session_id: "e-1", transcript_path: path }); // read in flight
  await hook({ event: "UserPromptSubmit", session_id: "e-1", prompt: "hi" }); // numbered before the read's records
  await slow.release();
  await bridge.idle();
  expect(notices.filter((n) => n.kind === "error")).toEqual([]);
  expect((await store.readRaw("s1")).map((r) => [r.seq, r.channel])).toEqual([
    [1, "hook"],
    [2, "hook"],
    [3, "transcript"],
  ]);
  const seqs = (await store.readEvents("s1", 1)).map((e) => e.seq);
  expect(seqs).toEqual(seqs.map((_, i) => i + 1));
});

test("a hook that arrives while the session loads is stored in order with the first read", async () => {
  const store = new MemoryStore();
  const slow = slowFs(LINE);
  const { bridge, notices, hook } = setup(store, slow.fs);
  const opened = bridge.openSession({ id: "s1", agent: "echo", source: "terminal", native_id: "e-1", agent_version: "1.0.0", transcript_path: path });
  await hook({ event: "UserPromptSubmit", session_id: "e-1", prompt: "hi" });
  await slow.release();
  await opened;
  await slow.release();
  await bridge.idle();
  expect(notices.filter((n) => n.kind === "error")).toEqual([]);
  expect((await store.readRaw("s1")).map((r) => r.channel)).toEqual(["hook", "transcript"]);
});

test("a store that cannot load a session's history drops the session and rejects openSession", async () => {
  const store = new MemoryStore();
  store.head = () => Promise.reject(new Error("disk unavailable"));
  const { bridge, notices } = setup(store, slowFs("").fs);
  await expect(bridge.openSession({ id: "s1", agent: "echo", source: "terminal", native_id: "e-1" })).rejects.toThrow("could not be opened");
  expect(bridge.engine.sessions()).toEqual([]);
  expect(notices.flatMap((n) => (n.kind === "error" ? [n.code] : n.kind === "session_closed" ? [n.kind] : []))).toEqual(["load_failed", "session_closed"]);
});

test("a listener that throws does not stop the bridge", async () => {
  const { bridge, hook } = setup(new MemoryStore(), slowFs("").fs);
  bridge.onEvent(() => {
    throw new Error("listener bug");
  });
  await bridge.openSession({ id: "s1", agent: "echo", source: "terminal", native_id: "e-1" });
  expect((await hook({ event: "Stop", session_id: "e-1" })).status).toBe(200);
  await bridge.idle();
});

test("stored events that cannot be read: the session opens in a new epoch decoded again from its raw records", async () => {
  const { echoScript, World } = await import("../src/index.js");
  const store = new MemoryStore();
  const world = new World({ adapters: [echo] }, store);
  const session = await echoScript.start(world);
  await echoScript.deliver!(world, session, "question");
  await echoScript.reply!(world, session, "answer");
  await echoScript.endTurn!(world, session);
  const phone = await world.connect("phone");
  const before = await phone.subscribe(session);
  // A new bridge on the same store, whose event reads fail.
  store.readEvents = () => Promise.reject(new Error("corrupt"));
  const second = new World({ adapters: [echo] }, store);
  await second.open({ id: session, agent: "echo", agent_version: "1.0.0", terminal: { writable: true, cols: 80, rows: 24 }, reattach: { run: "run-1" } });
  expect(second.bridge.engine.sessions()).toEqual([session]);
  expect(second.diagnostics()).toContain("events_unreadable");
  const tablet = await second.connect("tablet");
  const after = await tablet.subscribe(session);
  expect(after.cursor.epoch).toBe(before.cursor.epoch + 1);
  const timeline = (s: typeof before) => [s.turns.map((t) => [t.id, t.status]), s.items.map((i) => [i.id, i.body])];
  expect(timeline(after)).toEqual(timeline(before));
  expect(after.session.state.fresh).toBe(false);
  const resumed = (await tablet.call("session/subscribe", { session, after: before.cursor })) as { mode: string; reset?: string };
  expect([resumed.mode, resumed.reset]).toEqual(["snapshot", "epoch_changed"]);
});

test("re-decoding on unreadable events preserves initial ext, session/set_meta ext, user title and archived_at", async () => {
  const { echoScript, World } = await import("../src/index.js");
  const store = new MemoryStore();
  const world = new World({ adapters: [echo], config: { lifecycle: { agents: [{ id: "echo", version: "1.0.0" }] } } }, store);
  const phone = await world.connect("phone");
  const created = (await phone.call("session/create", {
    agent: "echo",
    idempotency_key: "create-meta",
    ext: { _app: { owner: "u1" }, _keep: { v: 1 } },
  })) as { session: { id: string } };
  const session = created.session.id;
  await phone.subscribe(session);
  await echoScript.title!(world, session, "From agent");
  await phone.call("session/set_meta", { session, title: "User title", archived: true, ext: { _app: { owner: "u1", pinned: true } } });
  const before = phone.snapshot(session);
  const archivedAt = before.session.archived_at;
  expect(archivedAt).toBeDefined();
  // An agent title after the user title must stay ignored after re-decoding too.
  await echoScript.title!(world, session, "Agent later title");
  await world.advance(5_000);
  const beforeListed = (await phone.call("sessions/list", { archived: "all" })) as { sessions: { id: string; ext?: unknown; title?: string; archived_at?: string }[] };
  expect(beforeListed.sessions.find((s) => s.id === session)).toMatchObject({
    title: "User title",
    archived_at: archivedAt,
    ext: { _app: { owner: "u1", pinned: true }, _keep: { v: 1 } },
  });

  store.readEvents = () => Promise.reject(new Error("corrupt"));
  const second = new World({ adapters: [echo] }, store);
  await second.open({ id: session, agent: "echo", agent_version: "1.0.0", terminal: { writable: true, cols: 80, rows: 24 }, reattach: { run: "run-1" } });
  expect(second.diagnostics()).toContain("events_unreadable");
  const tablet = await second.connect("tablet");
  const after = await tablet.subscribe(session);
  expect(after.cursor.epoch).toBe(before.cursor.epoch + 1);
  expect(after.session.title).toBe("User title");
  expect(after.session.title_source).toBe("user");
  expect(after.session.archived_at).toBe(archivedAt);
  expect(after.session.ext).toEqual({ _app: { owner: "u1", pinned: true }, _keep: { v: 1 } });
  const afterListed = (await tablet.call("sessions/list", { archived: "all" })) as { sessions: { id: string; ext?: unknown; title?: string; title_source?: string; archived_at?: string }[] };
  expect(afterListed.sessions.find((s) => s.id === session)).toMatchObject({
    title: "User title",
    title_source: "user",
    archived_at: archivedAt,
    ext: { _app: { owner: "u1", pinned: true }, _keep: { v: 1 } },
  });
});

test("re-decoding on a decoder version change preserves metadata edits including clears and deletes", async () => {
  const { defineAgent } = await import("@agent-bridge/adapter");
  const { echoScript, World } = await import("../src/index.js");
  const store = new MemoryStore();
  const world = new World({ adapters: [echo], config: { lifecycle: { agents: [{ id: "echo", version: "1.0.0" }] } } }, store);
  const phone = await world.connect("phone");
  const created = (await phone.call("session/create", {
    agent: "echo",
    idempotency_key: "create-upgrade",
    ext: { _drop: { old: true }, _stay: { n: 1 } },
  })) as { session: { id: string } };
  const session = created.session.id;
  await phone.subscribe(session);
  await phone.call("session/set_meta", { session, title: "First user", archived: true });
  await world.advance(1_000);
  await phone.call("session/set_meta", { session, title: null, archived: false, ext: { _drop: null, _added: { ok: true } } });
  await world.advance(1_000);
  await echoScript.title!(world, session, "Agent between");
  await phone.call("session/set_meta", { session, title: "Final user", archived: true });
  const finalArchivedAt = phone.snapshot(session).session.archived_at;
  expect(finalArchivedAt).toBeDefined();
  await echoScript.title!(world, session, "Ignored after final");

  const terminal = echo.forms.terminal!;
  const echoV2 = defineAgent({
    ...echo,
    forms: {
      terminal: {
        ...terminal,
        decoder: (ctx) => {
          const inner = terminal.decoder(ctx);
          return { ...inner, version: `${inner.version}-next` };
        },
      },
    },
  });
  const second = new World({ adapters: [echoV2] }, store);
  await second.open({ id: session, agent: "echo", agent_version: "1.0.0" });
  const tablet = await second.connect("tablet");
  const after = await tablet.subscribe(session);
  expect(after.cursor.epoch).toBe(2);
  expect(after.session.title).toBe("Final user");
  expect(after.session.title_source).toBe("user");
  expect(after.session.archived_at).toBe(finalArchivedAt);
  expect(after.session.ext).toEqual({ _stay: { n: 1 }, _added: { ok: true } });
  const listed = (await tablet.call("sessions/list", { archived: "all" })) as { sessions: { id: string; ext?: unknown; title?: string; title_source?: string; archived_at?: string }[] };
  expect(listed.sessions.find((s) => s.id === session)).toMatchObject({
    title: "Final user",
    title_source: "user",
    archived_at: finalArchivedAt,
    ext: { _stay: { n: 1 }, _added: { ok: true } },
  });
});
