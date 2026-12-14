// The user types in an unlabelled hc shell. Only hc, its process tree and the echo agent are simulated.
import { expect, test } from "bun:test";
import { access, mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { EventEnvelopeSchema, isJsonObject, knownEvent, METHODS, utf8Decode, utf8Encode } from "@agent-bridge/protocol";
import { CliSocketClient } from "../../src/cli/client.js";
import { HerdrCoreTerminalHost } from "../../src/node/terminal-hosts/herdr-core/adapter.js";
import { OPS, opMethod } from "../../src/ops/index.js";
import { COVE_EXT } from "../../src/ops/types/session.js";
import { GIT_INSPECT_TIMEOUT_MS, NODE_TICK_INTERVAL_MS, TERMINAL_FOREGROUND_GRACE_MS, TERMINAL_FOREGROUND_INTERVAL_MS, TERMINAL_HOST_TIMEOUT_MS } from "../../src/shared/constants.js";
import { probeAgent, RealHubNodeFixture } from "../node/real-hub-fixture.js";
import { FakeByteTransport } from "../node/terminal-hosts/fake-bytes.js";
import { FakeHcServer } from "../node/terminal-hosts/fake-hc.js";
import { readResult } from "./case.js";

test("a hand-started agent keeps one terminal and history, accepts a prompt and a held card, and leaves the shell alone", async () => {
  const f = await RealHubNodeFixture.create();
  const streams = new FakeByteTransport();
  const hc = new FakeHcServer(streams);
  const connect = () => new HerdrCoreTerminalHost({ socketPath: hc.path, dialer: streams, scheduler: f.scheduler });
  const user = connect();
  const project = join(f.homeDir, "project");
  const transcript = join(f.homeDir, ".echo", "sessions", "manual.jsonl");
  let native = "hand-started";
  const foreground = { pid: 200, name: probeAgent, cwd: project };
  try {
    await mkdir(project);
    await mkdir(dirname(transcript), { recursive: true });
    await writeFile(
      transcript,
      [
        { type: "session", id: native },
        { type: "history", turns: [{ prompt: "before the node", reply: "from the record" }] },
      ]
        .map((line) => JSON.stringify(line))
        .join("\n") + "\n",
    );
    const shell = await user.start({ command: ["/bin/sh"], cwd: project, env: {}, labels: {}, cols: 80, rows: 24 });
    const terminal = hc.terminal(shell.terminal);
    terminal.foreground = foreground;
    hc.output(shell.terminal, utf8Encode("> "));
    const local = new CliSocketClient({ socketPath: f.paths.cliSocketFile, transport: f.unix, scheduler: f.scheduler });
    const hook = (event: string, fields = {}, pid = 201) =>
      local.hook({ terminal: shell.terminal, hook_pid: pid, agent: probeAgent, body: JSON.stringify({ event, session_id: native, transcript_path: transcript, ...fields }) });
    expect(await hook("SessionStart")).toBeUndefined();
    await f.startHub();
    const start = () =>
      f.startNode({
        wrapTerminalHost: connect,
        runner: {
          async exec(program, args, options) {
            if (program === "ps") expect(options?.timeoutMs).toBe(TERMINAL_HOST_TIMEOUT_MS);
            if (program === "git" && args.includes("list")) expect(options?.timeoutMs).toBe(GIT_INSPECT_TIMEOUT_MS);
            const parents: Record<string, string> = { "201": "200 ??", "200": "100 ttys1", "203": "204 ??", "204": "200 ??" };
            const parent = program === "ps" && parents[args.at(-1) ?? ""];
            return parent ? { exitCode: 0, stdout: parent, stderr: "" } : { exitCode: 1, stdout: "", stderr: "" };
          },
        },
      });
    let node = await start();
    await f.waitForLinks(node);
    const phone = await f.openOwner();
    const device = node.control.welcome!.device_id;
    const existing = join(f.homeDir, "existing");
    await mkdir(existing);
    readResult(await phone.call(opMethod("repo/add"), { device, path: existing }), OPS["repo/add"].result);
    const projects = async () => readResult(await phone.call(opMethod("worktree/list"), { device }), OPS["worktree/list"].result).items.map((ws) => [ws.path, ws.position]);

    await hook("SessionStart", { subagent: true });
    await hook("SessionStart", {}, 202);
    await hook("SessionStart", {}, 203);
    await hook("SessionStart", { transcript_path: join(f.homeDir, "wrong.jsonl") });
    expect(node.bridge.engine.sessions()).toEqual([]);
    const both = await Promise.all([hook("SessionStart"), hook("SessionStart")]);
    expect(both.map((r) => r?.status)).toEqual([200, 200]);
    const session = node.bridge.engine.sessions()[0]!;
    expect(node.bridge.engine.sessions()).toEqual([session]);
    expect(hc.calls.filter((call) => call.method === "terminal.run")).toHaveLength(1);
    expect(hc.calls.filter((call) => call.method === "terminal.attach")).toHaveLength(1);
    await node.bridge.idle();
    await f.scheduler.advanceBy(NODE_TICK_INTERVAL_MS);
    await node.store.flush();
    await f.wire.settled();
    expect(await projects()).toEqual([
      [existing, 0],
      [project, 1],
    ]);
    expect(node.repos.getByPath(project)?.source).toBe("discovered");
    const list = async () => readResult(await phone.call(opMethod("session/list"), { session }), OPS["session/list"].result);
    const adopted = (await list()).items;
    expect(adopted).toMatchObject([{ summary: { id: session, origin: { kind: "external" }, read_only: false, ext: { [COVE_EXT]: { origin: "adopted" } } }, created_by: { kind: "device" } }]);
    expect(adopted[0]?.summary.ext?.[COVE_EXT]).not.toHaveProperty("shell_session");
    const snapshot = async () => {
      const view = readResult(await phone.call("session/subscribe", { session, tail_turns: 5 }), METHODS["session/subscribe"].result);
      if (view.mode !== "snapshot") throw new Error("expected initial snapshot");
      return view.snapshot;
    };
    const view = await snapshot();
    expect(view.items.map((item) => item.fallback)).toContain("from the record");
    expect(view.session.capabilities["session.prompt@1"]).toBeDefined();
    const written = Promise.withResolvers<void>();
    const off = hc.onInput((t) => {
      if (
        t.address === terminal.address &&
        t.inputs
          .map((i) => utf8Decode(i.bytes))
          .join("")
          .includes("from phone\r")
      )
        written.resolve();
    });
    readResult(await phone.call("session/prompt", { session, input_id: "message", parts: [{ type: "text", text: "from phone" }] }), METHODS["session/prompt"].result);
    await written.promise;
    off();
    await hook("UserPromptSubmit", { prompt: "from phone" });
    const decision = hook("PermissionRequest", { id: "request", tool: "Read" });
    let interaction: import("@agent-bridge/protocol").Interaction | undefined;
    await phone.peer.waitForNotice!((msg) => {
      if (!isJsonObject(msg) || msg.method !== "session/event") return false;
      const event = knownEvent(EventEnvelopeSchema.parse(msg.params).event);
      if ((event?.type !== "interaction_opened" && event?.type !== "interaction_updated") || !event.interaction.answerable.includes("client")) return false;
      interaction = event.interaction;
      return true;
    });
    const card = interaction!;
    readResult(
      await phone.call("interaction/respond", { session, interaction: card.id, occurrence: card.occurrence, option: card.options.find((o) => o.kind === "allow_once")!.id, idempotency_key: "allow" }),
      METHODS["interaction/respond"].result,
    );
    expect(JSON.parse((await decision)!.body)).toMatchObject({ decision: "allow" });
    native = "after-clear";
    expect(await hook("SessionStart", { source: "clear" })).toMatchObject({ status: 200 });
    expect(node.bridge.engine.sessions()).toEqual([session]);
    expect(node.bridge.engine.session(session)?.native?.id).toBe(native);
    expect(node.terminals.recordAt(terminal.address)).toMatchObject({ session, native_id: native });
    expect(hc.calls.filter((call) => call.method === "terminal.run")).toHaveLength(1);
    expect(hc.calls.filter((call) => call.method === "terminal.attach")).toHaveLength(1);
    await node.stop();
    expect(await hook("Stop")).toBeUndefined();
    node = await start();
    await f.waitForLinks(node);
    await node.bridge.idle();
    expect(await projects()).toEqual([
      [existing, 0],
      [project, 1],
    ]);
    expect(node.terminals.recordAt(terminal.address)?.session).toBe(session);
    expect(node.bridge.engine.session(session)?.run?.writable).toBe(true);
    expect(await hook("Stop")).toEqual({ status: 200, body: "" });
    terminal.foreground = { pid: terminal.pid, name: "sh", cwd: project };
    const before = terminal.inputs.length;
    await node.terminals.write(session, utf8Encode("after exit"));
    await node.terminals.idle();
    expect(terminal.inputs).toHaveLength(before);
    expect(terminal.state).toBe("live");
    await f.wire.waitFor(() => node.bridge.engine.session(session)?.state.presence === "exited");
    expect(node.terminals.recordAt(terminal.address)).toBeUndefined();
    await phone.peer.close();
  } finally {
    await f.close();
    user.close();
    hc.stop();
  }
});

test("idle foreground polling and confirmed signal exits leave hand-started shells and keep launch files until exit", async () => {
  const f = await RealHubNodeFixture.create();
  const streams = new FakeByteTransport();
  const hc = new FakeHcServer(streams);
  const options = { socketPath: hc.path, dialer: streams, scheduler: f.scheduler };
  const user = new HerdrCoreTerminalHost(options);
  const term = Promise.withResolvers<void>();
  const kill = Promise.withResolvers<void>();
  const signals: { pid: number; signal: string }[] = [];
  const host = new HerdrCoreTerminalHost({
    ...options,
    signalProcess(pid, signal) {
      signals.push({ pid, signal });
      if (signal === "SIGTERM") term.resolve();
      else kill.resolve();
    },
  });
  try {
    await f.startHub();
    const node = await f.startNode({
      wrapTerminalHost: () => host,
      runner: {
        async exec(program, args) {
          const pid = Number(args.at(-1));
          return program === "ps" ? { exitCode: 0, stdout: pid - 1 + " ttys1", stderr: "" } : { exitCode: 1, stdout: "", stderr: "" };
        },
      },
    });
    await f.waitForLinks(node);
    const local = new CliSocketClient({ socketPath: f.paths.cliSocketFile, transport: f.unix, scheduler: f.scheduler });
    const adopt = async (pid: number) => {
      const shell = await user.start({ command: ["/bin/sh"], cwd: f.homeDir, env: {}, labels: {}, cols: 80, rows: 24 });
      const terminal = hc.terminal(shell.terminal);
      terminal.foreground = { pid, name: probeAgent, cwd: f.homeDir };
      expect(await local.hook({ terminal: shell.terminal, hook_pid: pid + 1, agent: probeAgent, body: JSON.stringify({ event: "SessionStart", session_id: `hand-${pid}` }) })).toMatchObject({
        status: 200,
      });
      const session = node.terminals.recordAt(terminal.address)!.session;
      const returnToShell = () => {
        terminal.foreground = { pid: terminal.pid, name: "sh", cwd: f.homeDir };
      };
      return { terminal, session, returnToShell };
    };

    const idle = await adopt(200);
    idle.returnToShell();
    await f.scheduler.advanceBy(TERMINAL_FOREGROUND_INTERVAL_MS);
    await f.wire.waitFor(() => node.bridge.engine.session(idle.session)?.state.presence === "exited");
    expect(node.terminals.recordAt(idle.terminal.address)).toBeUndefined();
    expect(idle.terminal.state).toBe("live");
    expect(idle.terminal.inputs).toHaveLength(0);

    const stubborn = await adopt(300);
    const launchFile = f.paths.launchEnvFile(stubborn.session);
    await mkdir(f.paths.launchDir, { recursive: true });
    await writeFile(launchFile, "{}");
    const end = node.terminals.end(stubborn.session);
    await term.promise;
    let retired = false;
    const endAll = node.terminals.endAll().then(() => {
      retired = true;
    });
    await f.scheduler.advanceBy(TERMINAL_FOREGROUND_GRACE_MS - 1);
    expect(signals).toEqual([{ pid: 300, signal: "SIGTERM" }]);
    expect(retired).toBe(false);
    await f.scheduler.advanceBy(1);
    await kill.promise;
    expect(signals).toEqual([
      { pid: 300, signal: "SIGTERM" },
      { pid: 300, signal: "SIGKILL" },
    ]);
    expect(retired).toBe(false);
    expect(node.terminals.recordedSessions()).toContain(stubborn.session);
    await access(launchFile);

    stubborn.returnToShell();
    await f.scheduler.advanceBy(TERMINAL_FOREGROUND_INTERVAL_MS);
    await Promise.all([end, endAll]);
    expect(node.bridge.engine.session(stubborn.session)?.state.presence).toBe("exited");
    expect(node.terminals.recordAt(stubborn.terminal.address)).toBeUndefined();
    expect(node.terminals.recordedSessions()).not.toContain(stubborn.session);
    await expect(access(launchFile)).rejects.toMatchObject({ code: "ENOENT" });
    expect(stubborn.terminal.state).toBe("live");
    expect(hc.calls.some((call) => call.method === "terminal.kill")).toBe(false);
  } finally {
    await f.close();
    host.close();
    user.close();
    hc.stop();
  }
});
