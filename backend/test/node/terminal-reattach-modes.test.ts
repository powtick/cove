// Drive the node's real reopen path and Codex input strategy, ending at the in-memory host's writes.
import { expect, onTestFinished, spyOn, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import codex from "@agent-bridge/adapter-codex";
import shell from "@agent-bridge/adapter-shell";
import { PROTOCOL_VERSION, utf8Decode, utf8Encode } from "@agent-bridge/protocol";
import { encodeRpc, request } from "@agent-bridge/wire";
import { NodeRuntime } from "../../src/node/runtime.js";
import { IdentityStore } from "../../src/node/storage/identity.js";
import { createNodePaths } from "../../src/node/storage/paths.js";
import { TerminalRecords } from "../../src/node/terminal/records.js";
import { TERMINAL_SESSION_LABEL } from "../../src/node/terminal-hosts/host.js";
import { FakeClock, FakeScheduler } from "./helpers.js";
import { FakeTerminalHost } from "./terminal-hosts/fake-host.js";

const session = "00000000-0000-7000-8000-000000000001";
const owner = "00000000-0000-7000-8000-000000000002";
const enable = "\x1b[?2004h";
const disable = "\x1b[?2004l";
const composer = ">_ OpenAI Codex (v0.177.4)\r\n›  \r\n? for shortcuts";
const text = "abc你好";
const bracketed = [`\x1b[200~${text}\x1b[201~`, "\r"];
const plain = [text, "\r"];

async function attach(early = "", kind: "agent" | "foreground" | "setup" = "agent") {
  const homeDir = await mkdtemp(join(tmpdir(), "cove-reattach-"));
  const nodeDir = join(homeDir, "node");
  const paths = createNodePaths(nodeDir);
  const clock = new FakeClock();
  const host = new FakeTerminalHost();
  const { daemon } = host;
  const label = kind === "foreground" ? owner : session;
  const { terminal, pid } = await host.start({ command: ["fixture"], env: {}, labels: { [TERMINAL_SESSION_LABEL]: label }, cols: 200, rows: 120 });
  const target = daemon.terminal(terminal);
  if (early) daemon.output(terminal, utf8Encode(early));
  const records = new TerminalRecords(paths.terminalsFile);
  const record = { session, pid, terminal, agent: codex.id, run: session };
  if (kind === "foreground") {
    const foreground = { pid: 123, program: codex.id, cwd: homeDir };
    const current = { ...target.record(), foreground };
    Object.assign(host, { inspect: async () => current });
    spyOn(host, "list").mockResolvedValue([current]);
    await records.upsert({ session: owner, pid, terminal, agent: shell.id, run: owner });
    await records.upsert({ ...record, shell_session: owner, native_id: "native", foreground_pid: foreground.pid, cwd: homeDir });
  } else if (kind === "setup") {
    await records.upsert({ ...record, agent: shell.id, setup: { kind: "login", agent: codex.id } });
  } else await records.upsert(record);
  await new IdentityStore(paths.identityFile).save({ format: 1, device_id: "dev", host_id: "host", credential: "fixture", hub: { id: "hub", addrs: ["localhost"], fingerprint: "fixture" } });
  // Only construct the runtime. No CLI socket, control link, hook installation or agent probe.
  const runtime = await NodeRuntime.create({ nodeDir, homeDir, nodeVersion: "0.1.0", clock, scheduler: new FakeScheduler(clock), terminalHost: host, adapters: [codex, shell], catalog: {} });
  const { terminals, bridge } = runtime;
  onTestFinished(async () => {
    terminals.close();
    host.close();
    await bridge.idle();
    await runtime.store.flush();
    await rm(homeDir, { recursive: true, force: true });
  });
  const errors: string[] = [];
  bridge.onEvent((notice) => {
    if (notice.kind === "error") errors.push(notice.code);
  });
  const output: string[] = [];
  const shellOutput: string[] = [];
  const frames: string[][] = [];
  bridge.onInput((input) => {
    if (input.type === "screen" && input.session === session) frames.push(input.snapshot.lines.filter(Boolean));
    if (input.type === "terminal_output") (input.session === owner ? shellOutput : output).push(utf8Decode(input.bytes));
  });
  const attached = await terminals.reattachAll();
  expect(attached).toContainEqual(expect.objectContaining({ session, alive: true }));
  expect(utf8Decode(attached[0]!.firstScreen)).toBe(early);

  async function paint(bytes: string) {
    daemon.output(terminal, utf8Encode(bytes));
    await terminals.settled(session);
    await bridge.idle();
  }

  async function open() {
    for (const item of attached) await runtime.reopenReattached(item);
    // The fixture has no hosted history to supply the running agent's version.
    if (kind !== "setup") await bridge.sessionFacts(session, { agent_version: "0.177.4" });
  }

  async function prompt() {
    await bridge.onClientConnected("client");
    await bridge.onClientBytes("client", encodeRpc(request(1, "initialize", { protocol_versions: [PROTOCOL_VERSION], client: { name: "fixture" } })));
    await bridge.onClientBytes("client", encodeRpc(request(2, "session/prompt", { session, input_id: "prompt", parts: [{ type: "text", text }] })));
    await bridge.idle();
    return target.inputs.map(({ bytes }) => utf8Decode(bytes));
  }

  return { paint, open, prompt, errors, output, shellOutput, frames, daemon, terminals, target, store: runtime.store };
}

test.each(["agent", "setup", "foreground"] as const)("registration during a frame skips both the stale and partial pictures (%s)", async (kind) => {
  const t = await attach("initial", kind);
  await t.paint("\x1b[?2026h\x1b[2J\x1b[Hpartial");
  await t.open();
  expect(t.frames).toEqual([]);
  await t.paint(" and complete\x1b[?2026l");
  expect(t.frames).toEqual([["partial and complete"]]);
  expect(t.errors).toEqual([]);
});

test("a large first paint can arrive after attach and before the bridge opens", async () => {
  const t = await attach();
  await t.paint(enable + "line\r\n".repeat(4000) + composer);
  await t.open();
  expect(await t.prompt()).toEqual(bracketed);
  expect(t.errors).toEqual([]);
  expect(t.output).toEqual([enable]);
});

test("a late first paint with paste disabled stays unbracketed", async () => {
  const t = await attach();
  await t.paint(disable + composer);
  await t.open();
  expect(await t.prompt()).toEqual(plain);
  expect(t.errors).toEqual([]);
});

test("the latest parsed mode wins when the rest of the paint disables paste", async () => {
  const t = await attach(enable);
  await t.paint(disable + composer);
  await t.open();
  expect(await t.prompt()).toEqual(plain);
  expect(t.errors).toEqual([]);
});

test("a paste mode sequence can span attach, registration and live output", async () => {
  const t = await attach("\x1b[?");
  await t.paint("20");
  await t.open();
  await t.paint(`04h${composer}`);
  expect(await t.prompt()).toEqual(bracketed);
  expect(t.errors).toEqual([]);
});

test("a complete early paint enables paste and live output stays in order", async () => {
  const t = await attach(enable + composer);
  await t.open();
  await t.paint("one");
  await t.paint("two");
  expect(await t.prompt()).toEqual(bracketed);
  expect(t.output.slice(-2)).toEqual(["one", "two"]);
});

test("a first paint after registration follows the ordinary live output path once", async () => {
  const t = await attach();
  await t.open();
  await t.paint(enable + composer);
  expect(await t.prompt()).toEqual(bracketed);
  expect(t.output).toEqual([enable + composer]);
});

test("a live mode change after registration can disable paste", async () => {
  const t = await attach(enable + composer);
  await t.open();
  await t.paint(disable);
  expect(await t.prompt()).toEqual(plain);
});

test.each(["agent", "setup", "foreground"] as const)("output during history loading hands off modes and publishes its frame once (%s)", async (kind) => {
  const t = await attach(enable + composer, kind);
  const head = t.store.head.bind(t.store);
  const registered = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  spyOn(t.store, "head").mockImplementation(async (id) => {
    if (id !== session) return head(id);
    registered.resolve();
    await finish.promise;
    return head(id);
  });
  const reopening = t.open();
  await registered.promise;
  const live = `${disable}\x1b[?2026h\x1b[2J\x1b[H${composer}\x1b[?2026l`;
  t.daemon.output(t.target.address, utf8Encode(live));
  await t.terminals.settled(session);
  finish.resolve();
  await reopening;
  expect(t.frames).toEqual([composer.split("\r\n")]);
  if (kind !== "setup") expect(await t.prompt()).toEqual(plain);
  expect(t.output.at(-1)).toBe(live);
});

test("a foreground agent gets its shell's current mode and returns the updated mode on exit", async () => {
  const t = await attach("", "foreground");
  await t.paint(enable + composer);
  await t.open();
  expect(await t.prompt()).toEqual(bracketed);
  expect(t.shellOutput).toEqual([]);
  await t.paint(disable);
  expect(t.errors).toEqual([]);
  await t.terminals.release(session);
  expect(t.shellOutput.join("")).toContain(disable);
});

test("setup reattachment passes modes without replaying terminal queries or past replies", async () => {
  const t = await attach("\x1b[6n\x1b]7501;?\x07", "setup");
  await t.paint(`${enable}\x1b[6n`);
  await t.open();
  expect(t.output.join("")).toContain(enable);
  expect(t.output.join("")).not.toContain("7501");
  expect(t.target.inputs).toEqual([]);
  const answered = Promise.withResolvers<void>();
  const write = t.terminals.write.bind(t.terminals);
  spyOn(t.terminals, "write").mockImplementation((id, bytes) => answered.resolve(write(id, bytes)));
  await t.paint("\x1b[6n");
  await answered.promise;
  expect(t.target.inputs.map(({ bytes }) => utf8Decode(bytes))).toEqual(["\x1b[1;1R"]);
  expect(t.errors).toEqual([]);
});

test("a rebuilt screen with paste off replaces the previous enabled mode", async () => {
  const t = await attach(enable + composer);
  await t.open();
  t.daemon.dropStreams();
  t.target.output.length = 0;
  t.daemon.output(t.target.address, utf8Encode(composer));
  t.daemon.emit({ type: "restart" });
  await t.terminals.idle();
  expect(await t.prompt()).toEqual(plain);
});
