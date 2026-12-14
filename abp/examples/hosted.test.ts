import { expect, test } from "bun:test";
import { BridgeEngine } from "@agent-bridge/bridge";
import { echoScript, MemoryStore } from "@agent-bridge/conformance";
import { concatBytes, utf8Encode } from "@agent-bridge/protocol";

import { type LineFile, LineOutbox, Machine, type MachineIo, MachineLinks } from "./hosted.js";
import { startHub } from "./hub.js";

/** A file of lines in memory. */
class Lines implements LineFile {
  lines: string[] = [];
  readLines = async () => [...this.lines];
  appendLines = async (lines: readonly string[]) => void this.lines.push(...lines);
  replaceLines = async (lines: readonly string[]) => {
    this.lines = [...lines];
  };
}

test("a hub keeps every machine's data; a machine behind NAT dials it, and loses nothing while the hub is away, a restart of its own included", async () => {
  let now = Date.UTC(2026, 0, 1);
  const host = { id: "laptop", name: "Laptop" };
  const session = "019b7a3c-0000-7000-8000-0000000000a1";
  const transcript = "/path/to/user/.echo/sessions/n-1.jsonl";
  const agentFiles = new Map<string, Uint8Array>();
  const outbox = new LineOutbox(new Lines(), new Lines());
  const io: MachineIo = {
    host,
    outbox,
    fs: {
      read: async (path, offset, length) => agentFiles.get(path)?.slice(offset, offset + length),
      stat: async (path) => (agentFiles.has(path) ? { size: agentFiles.get(path)!.length, file_id: "1" } : undefined),
      write: async () => undefined,
    },
    terminals: { write: () => undefined, resize: () => undefined },
    clock: { now: () => now },
  };
  const engine = () => new BridgeEngine({ server: { name: "laptop-bridge" }, host, hook_token: "t", home: "/path/to/user", adapters: [echoScript.agent], transcript_poll_ms: 0 });

  // The hub: its store stands for the product's database.
  const store = new MemoryStore();
  const links = new MachineLinks();
  const hub = await startHub({ upstreams: (aggregator) => links.serve(aggregator), clients: { send: () => undefined, close: () => undefined }, store, now: () => now }, [{ host, hosted: true }]);

  let machine = await Machine.start(io, engine());
  const settle = async () => {
    for (let i = 0; i < 10; i++) {
      await hub.aggregator.idle();
      await machine.bridge.idle();
      for (let j = 0; j < 10; j++) await Promise.resolve();
    }
  };
  const advance = async (ms: number) => {
    for (let left = ms; left > 0; left -= 1_000) {
      now += 1_000;
      machine.tick();
      await hub.aggregator.tick();
      await settle();
    }
  };
  // The machine dials the hub; the hub's links to it run over that connection.
  const dial = async () => {
    machine.dialled({ send: (message) => links.received(message) });
    await links.dialledIn(host.id, { send: (message) => machine.received(message) });
    await settle();
  };
  const hook = (event: string, extra: object = {}) =>
    machine.bridge.onHookHttp({ headers: { "X-ABP-Token": "t", "X-ABP-Agent": "echo", "X-ABP-Session": session }, body: utf8Encode(JSON.stringify({ event, session_id: "n-1", ...extra })) });
  const turn = async (n: number) => {
    await hook("UserPromptSubmit", { prompt: `question ${n}` });
    agentFiles.set(transcript, concatBytes(agentFiles.get(transcript) ?? new Uint8Array(), utf8Encode(`${JSON.stringify({ type: "agent", id: `a${n}`, text: `answer ${n}` })}\n`)));
    await machine.bridge.fileChanged(transcript);
    await hook("Stop");
    await settle();
  };

  await dial();
  await machine.bridge.openSession({ id: session, agent: "echo", source: "terminal", agent_version: "1.0.0", native_id: "n-1", terminal: { writable: true, cols: 80, rows: 24 } });
  await hook("SessionStart", { transcript_path: transcript });
  await turn(1);
  await advance(2_000);
  expect(hub.ledger.entries.get(session)).toEqual({ host: "laptop", finished: 1, lastReply: "answer 1" });
  // The hub has the machine's records verbatim, and its terminal log.
  expect((await store.readRaw(session)).filter((r) => r.channel === "hook").length).toBe(3);

  // The hub goes away. The machine goes on, then its product restarts, still without the hub.
  machine.hangUp();
  await links.hungUp(host.id);
  await turn(2);
  machine = await Machine.start(io, engine());
  await machine.bridge.openSession({
    id: session,
    agent: "echo",
    source: "terminal",
    agent_version: "1.0.0",
    native_id: "n-1",
    terminal: { writable: true, cols: 80, rows: 24 },
    reattach: { run: `${session}.1` },
  });
  await turn(3);
  expect(machine.store.unacknowledged).toBeGreaterThan(0);

  // Back: everything waiting in the outbox is shipped, decoded and counted.
  await dial();
  await advance(15_000);
  expect(machine.store.unacknowledged).toBe(0);
  expect(hub.ledger.entries.get(session)).toEqual({ host: "laptop", finished: 3, lastReply: "answer 3" });
  expect((await store.readRaw(session)).filter((r) => r.channel === "transcript").length).toBe(3);
});
