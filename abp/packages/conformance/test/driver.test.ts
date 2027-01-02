/** The driver keeps every store append in seq order, whatever order I/O completes in. */
import { describe, expect, spyOn, test } from "bun:test";
import { MAX_READ_RECORD_BYTES } from "@agent-bridge/adapter";
import echo from "@agent-bridge/adapter-echo";
import { type AgentFs, Bridge, BridgeEngine, type BridgeNotice, type Store } from "@agent-bridge/bridge";
import { rawRecordText, utf8Encode } from "@agent-bridge/protocol";

import { MemoryStore } from "../src/index.js";

const HOME = "/path/to/user";
const TOKEN = "t";
const path = `${HOME}/.echo/sessions/e-1.jsonl`;
const LINE = '{"type":"agent","id":"m1","text":"ready"}\n';

/** Hold the next read or stat after taking its snapshot of the file. */
function slowFs(content: string) {
  type Operation = "read" | "stat";
  let pending: { operation: Operation; start: () => void; wait: Promise<void> } | undefined;
  async function snapshot<T>(operation: Operation, value: T) {
    if (pending?.operation === operation) {
      const { start, wait } = pending;
      pending = undefined;
      start();
      await wait;
    }
    return value;
  }
  return {
    content,
    id: "1",
    hold(operation: Operation) {
      const started = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      pending = { operation, start: started.resolve, wait: release.promise };
      return { started: started.promise, release: release.resolve, fail: release.reject };
    },
    read(_path: string, offset: number, length: number) {
      return snapshot("read", utf8Encode(this.content).slice(offset, offset + length));
    },
    stat(): Promise<{ size: number; file_id?: string }> {
      return snapshot("stat", { size: utf8Encode(this.content).length, file_id: this.id });
    },
    write: async () => undefined,
  };
}

function setup(store: Store, fs: AgentFs, readChunk?: number) {
  const notices: BridgeNotice[] = [];
  const bridge = new Bridge(new BridgeEngine({ server: { name: "t" }, hook_token: TOKEN, home: HOME, adapters: [echo], transcript_poll_ms: 0, read_chunk: readChunk }), {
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

async function holdFirstRead(content: string, readChunk?: number) {
  const store = new MemoryStore();
  const fs = slowFs(content);
  const { bridge, notices, hook } = setup(store, fs, readChunk);
  await bridge.openSession({ id: "s1", agent: "echo", source: "terminal", native_id: "e-1", agent_version: "1.0.0" });
  const read = fs.hold("read");
  await hook({ event: "SessionStart", session_id: "e-1", transcript_path: path });
  await read.started;
  return { store, fs, bridge, notices, hook, read };
}

async function followTranscript(content: string) {
  const store = new MemoryStore();
  const fs = slowFs(content);
  const { bridge } = setup(store, fs);
  await bridge.openSession({ id: "s1", agent: "echo", source: "terminal", native_id: "e-1", transcript_path: path });
  return { store, fs, bridge };
}

test("records from a slow file read are stored after what was numbered before them", async () => {
  const { store, bridge, notices, hook, read } = await holdFirstRead(LINE);
  await hook({ event: "UserPromptSubmit", session_id: "e-1", prompt: "hi" }); // numbered before the read's records
  read.release();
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
  const fs = slowFs(LINE);
  const { bridge, notices, hook } = setup(store, fs);
  const read = fs.hold("read");
  const opened = bridge.openSession({ id: "s1", agent: "echo", source: "terminal", native_id: "e-1", agent_version: "1.0.0", transcript_path: path });
  await hook({ event: "UserPromptSubmit", session_id: "e-1", prompt: "hi" });
  await read.started;
  read.release();
  await opened;
  await bridge.idle();
  expect(notices.filter((n) => n.kind === "error")).toEqual([]);
  expect((await store.readRaw("s1")).map((r) => r.channel)).toEqual(["hook", "transcript"]);
});

test.each(["succeeds", "fails"])("a change during the first read is checked again when the read %s", async (outcome) => {
  const { store, fs, bridge, read } = await holdFirstRead("");
  fs.content = LINE;
  await bridge.fileChanged(path);
  if (outcome === "fails") read.fail(new Error("read failed"));
  else read.release();
  await bridge.idle();
  expect((await store.readRaw("s1")).filter((r) => r.channel === "transcript").map((r) => r.data)).toEqual([{ text: LINE.trimEnd() }]);
});

test.each(["succeeds", "fails"])("changes during a stat trigger one more check when the stat %s", async (outcome) => {
  const { store, fs, bridge } = await followTranscript("");
  const stats = spyOn(fs, "stat");
  const stat = fs.hold("stat");
  const checking = bridge.fileChanged(path);
  await stat.started;
  fs.content = LINE;
  await bridge.fileChanged(path);
  await bridge.fileChanged(path);
  if (outcome === "fails") stat.fail(new Error("stat failed"));
  else stat.release();
  await checking;
  await bridge.idle();
  expect(stats).toHaveBeenCalledTimes(2);
  expect((await store.readRaw("s1")).map((r) => r.data)).toEqual([{ text: LINE.trimEnd() }]);
});

test("a failed stat after a file change does not interrupt a chunked read", async () => {
  const { store, fs, bridge, read } = await holdFirstRead(LINE, LINE.length);
  const next = LINE.replace("m1", "m2");
  fs.content += next;
  await bridge.fileChanged(path);
  const stat = spyOn(fs, "stat").mockRejectedValueOnce(new Error("stat failed"));
  read.release();
  await bridge.idle();
  expect(stat).toHaveBeenCalledTimes(1);
  expect((await store.readRaw("s1")).filter((r) => r.channel === "transcript").map((r) => r.data)).toEqual([{ text: LINE.trimEnd() }, { text: next.trimEnd() }]);
});

async function expectReset(store: MemoryStore, content: string) {
  expect(await store.readRaw("s1")).toMatchObject([{ file: { offset: 0 }, data: { text: LINE.trimEnd() } }, { label: "file_reset" }, { file: { offset: 0 }, data: { text: content.trimEnd() } }]);
}

test.each(["truncated", "replaced"])("a file %s during a read is checked and read from the beginning", async (change) => {
  const { store, fs, bridge } = await followTranscript("");
  fs.content = LINE;
  const read = fs.hold("read");
  const reading = bridge.fileChanged(path); // Establish the file id before the read.
  await read.started;
  fs.content = LINE.replace("m1", "m2");
  if (change === "truncated") fs.content = fs.content.replace("ready", "ok");
  else fs.id = "2";
  await bridge.fileChanged(path);
  read.release();
  await reading;
  await bridge.idle();
  await expectReset(store, fs.content);
});

test("a truncation observed by a slow stat still triggers a fingerprint check if the file grows back", async () => {
  const { store, fs, bridge } = await followTranscript(LINE);
  const stats = spyOn(fs, "stat");
  fs.content = "";
  const stat = fs.hold("stat");
  const checking = bridge.fileChanged(path);
  await stat.started;
  fs.content = LINE.replace("m1", "m2");
  await bridge.fileChanged(path);
  stat.release();
  await checking;
  await bridge.idle();
  expect(stats).toHaveBeenCalledTimes(2);
  await expectReset(store, fs.content);
});

test("a file that regrows with the same first record is reread after an observed truncation", async () => {
  const second = LINE.replace("m1", "m2");
  const rewritten = second.replace("ready", "later");
  const { store, fs, bridge } = await followTranscript(LINE + second);
  fs.content = "";
  const stat = fs.hold("stat");
  const checking = bridge.fileChanged(path);
  await stat.started;
  fs.content = LINE + rewritten;
  const recheck = spyOn(fs, "stat").mockResolvedValueOnce({ size: utf8Encode(fs.content).length });
  await bridge.fileChanged(path);
  stat.release();
  await checking;
  await bridge.idle();
  expect(recheck).toHaveBeenCalledTimes(1);
  expect(await store.readRaw("s1")).toMatchObject([
    { data: { text: LINE.trimEnd() } },
    { data: { text: second.trimEnd() } },
    { label: "file_reset" },
    { file: { offset: 0 }, data: { text: LINE.trimEnd() } },
    { file: { offset: LINE.length }, data: { text: rewritten.trimEnd() } },
  ]);
  expect((await store.head("s1")).cursors[path]?.file_id).toBe(fs.id);
});

test("a store that cannot load a session's history drops the session and rejects openSession", async () => {
  const store = new MemoryStore();
  store.head = () => Promise.reject(new Error("disk unavailable"));
  const { bridge, notices } = setup(store, slowFs(""));
  await expect(bridge.openSession({ id: "s1", agent: "echo", source: "terminal", native_id: "e-1" })).rejects.toThrow("could not be opened");
  expect(bridge.engine.sessions()).toEqual([]);
  expect(notices.flatMap((n) => (n.kind === "error" ? [n.code] : n.kind === "session_closed" ? [n.kind] : []))).toEqual(["load_failed", "session_closed"]);
});

test("a listener that throws does not stop the bridge", async () => {
  const { bridge, hook } = setup(new MemoryStore(), slowFs(""));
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

describe("long records", () => {
  /** A file of plain characters, read without encoding it each time. */
  function bigFile(...parts: string[]) {
    let bytes = Buffer.from(parts.join(""), "latin1");
    const reads: number[] = [];
    return {
      reads,
      append: (text: string) => {
        bytes = Buffer.concat([bytes, Buffer.from(text, "latin1")]);
      },
      read: async (_path: string, offset: number, length: number) => {
        reads.push(length);
        return new Uint8Array(bytes.subarray(offset, offset + length));
      },
      stat: async () => ({ size: bytes.length, file_id: "1" }),
      write: async () => undefined,
    };
  }
  const spec = { id: "s1", agent: "echo", source: "terminal", native_id: "e-1", transcript_path: path } as const;
  const NEXT = LINE.replace("m1", "m2");

  test("a record with images over the limit is stored with its text, and read in growing pieces", async () => {
    const long = `${JSON.stringify({ type: "agent", id: "m3", text: "see", images: ["A", "B", "C"].map((c) => c.repeat(1_000_000)) })}\n`;
    const store = new MemoryStore();
    const fs = bigFile(LINE, long, NEXT);
    const { bridge, notices } = setup(store, fs);
    await bridge.openSession(spec);
    await bridge.idle();
    const records = (await store.readRaw("s1")).map((r) => [r.label, r.file?.offset, rawRecordText(r)!] as const);
    expect(records.map(([label, offset]) => [label, offset])).toEqual([
      [undefined, 0],
      [undefined, LINE.length],
      [undefined, LINE.length + long.length],
    ]);
    const stored = JSON.parse(records[1]![2]);
    expect(stored).toMatchObject({ id: "m3", text: "see" });
    expect(stored.images.map((i: string) => i.length)).toEqual([1_000_000, 1_000_000, 0]);
    expect(notices.flatMap((n) => (n.kind === "diagnostic" && n.diagnostic.code.startsWith("record_") ? [n.diagnostic.code] : []))).toEqual(["record_trimmed"]);
    expect(fs.reads.length).toBeLessThan(12);
    expect((await store.head("s1")).cursors[path]?.offset).toBe(LINE.length + long.length + NEXT.length);
  });

  test.each([false, true])("a record too long to read is dropped whole and the next one is read (restarted in the middle of it: %s)", async (restarted) => {
    const store = new MemoryStore();
    const start = "x".repeat(MAX_READ_RECORD_BYTES + 200_000);
    const fs = bigFile(LINE, start);
    let { bridge } = setup(store, fs);
    await bridge.openSession(spec);
    await bridge.idle();
    expect((await store.head("s1")).cursors[path]?.offset).toBe(LINE.length);
    fs.append(`end\n${NEXT}`);
    if (restarted) {
      ({ bridge } = setup(store, fs));
      // The agent still runs: the bridge follows its file again.
      await bridge.openSession({ ...spec, terminal: { writable: true, cols: 80, rows: 24 } });
    }
    await bridge.fileChanged(path);
    await bridge.idle();
    const dropped = { path, offset: LINE.length, length: start.length + 3 };
    const records = (await store.readRaw("s1")).map((r) => [r.label, rawRecordText(r)]);
    expect(records).toEqual([
      [undefined, LINE.trimEnd()],
      ["record_dropped", JSON.stringify(dropped)],
      [undefined, NEXT.trimEnd()],
    ]);
  });
});
