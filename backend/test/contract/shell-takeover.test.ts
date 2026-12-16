// Exercise a shell launched through Cove, including the hook's inherited session ID.
import { expect, test } from "bun:test";
import { mkdir, symlink } from "node:fs/promises";
import { join } from "node:path";
import claude, { TESTED_VERSIONS } from "@agent-bridge/adapter-claude-code";
import echo from "@agent-bridge/adapter-echo";
import shell from "@agent-bridge/adapter-shell";
import { isJsonObject, METHODS, utf8Decode, utf8Encode } from "@agent-bridge/protocol";
import { CliSocketClient } from "../../src/cli/client.js";
import { AGENT_CATALOG } from "../../src/node/agents/catalog.js";
import { TerminalRecords } from "../../src/node/terminal/records.js";
import { HerdrCoreTerminalHost } from "../../src/node/terminal-hosts/herdr-core/adapter.js";
import { ChangedParamsSchema, CoveSessionSchema, OPS, opMethod } from "../../src/ops/index.js";
import { COVE_EXT } from "../../src/ops/types/session.js";
import { NODE_TICK_INTERVAL_MS, TERMINAL_FOREGROUND_INTERVAL_MS } from "../../src/shared/constants.js";
import { createLogger } from "../../src/shared/log.js";
import { probeAgent, RealHubNodeFixture } from "../node/real-hub-fixture.js";
import { FakeByteTransport } from "../node/terminal-hosts/fake-bytes.js";
import { FakeHcServer } from "../node/terminal-hosts/fake-hc.js";
import { addService } from "./b6-harness.js";
import { expectError, readResult } from "./case.js";
import { watch } from "./topics.js";

async function openShell(f: RealHubNodeFixture, hc: FakeHcServer, streams: FakeByteTransport) {
  const repo = join(f.homeDir, "repo");
  const tree = join(f.homeDir, "topic");
  const errors: unknown[] = [];
  const log = createLogger({ now: () => f.clock.now(), minLevel: "error", write: (line) => errors.push(JSON.parse(line)) });
  const start = () =>
    f.startNode({
      log,
      wrapTerminalHost: () =>
        new HerdrCoreTerminalHost({
          socketPath: hc.path,
          dialer: streams,
          scheduler: f.scheduler,
          signalProcess() {
            throw new Error("a managed terminal must be stopped through hc");
          },
        }),
      adapters: [shell, echo, claude],
      catalog: {
        [shell.id]: AGENT_CATALOG[shell.id]!,
        [probeAgent]: { id: probeAgent, name: "Echo", binary: probeAgent, versionArgs: ["--version"], installable: false },
        [claude.id]: { ...AGENT_CATALOG[claude.id]!, loginAlwaysOk: true },
      },
      runner: {
        async exec(program, args) {
          if (program === AGENT_CATALOG[claude.id]!.binary && args[0] === "--version") return { exitCode: 0, stdout: TESTED_VERSIONS[0]!, stderr: "" };
          if (program === "git" && args.includes("list") && (args[1] === repo || args[1] === tree)) {
            const stdout = `worktree ${repo}\nbranch refs/heads/main\n\nworktree ${tree}\nbranch refs/heads/feat/topic\n\n`;
            return { exitCode: 0, stdout, stderr: "" };
          }
          const pid = Number(args.at(-1));
          return program === "ps" && [200, 201, 300, 301].includes(pid) ? { exitCode: 0, stdout: `${pid - 1} ttys1`, stderr: "" } : { exitCode: 1, stdout: "", stderr: "" };
        },
      },
    });
  await f.startHub();
  const node = await start();
  await f.waitForLinks(node);
  const phone = await f.openOwner();
  const device = node.control.welcome!.device_id;
  const add = async (path: string) => readResult(await phone.call(opMethod("repo/add"), { device, path }), OPS["repo/add"].result).workspace;
  const root = join(f.homeDir, "project");
  await mkdir(root);
  const workspace = await add(root);
  const session = readResult(
    await phone.call(opMethod("session/create"), {
      request_id: "create-shell",
      device,
      agent: shell.id,
      place: { workspace: workspace.id },
    }),
    OPS["session/create"].result,
  ).session.id;
  const terminal = [...hc.terminals.values()].find((t) => t.env.ABP_SESSION_ID === session)!;
  const local = new CliSocketClient({ socketPath: f.paths.cliSocketFile, transport: f.unix, scheduler: f.scheduler });
  const hook = (fields = {}, pid = 201) =>
    local.hook({
      session_id: terminal.env.ABP_SESSION_ID!,
      hook_pid: pid,
      agent: probeAgent,
      body: JSON.stringify({ event: "SessionStart", session_id: "hand-started", ...fields }),
    });
  const foreground = (cwd = root) => {
    terminal.foreground = { pid: 200, name: probeAgent, cwd };
    hc.output(terminal.address, utf8Encode("> "));
  };
  const tick = async () => {
    await node.bridge.idle();
    await f.scheduler.advanceBy(NODE_TICK_INTERVAL_MS);
    await node.store.flush();
  };
  const adopt = async (cwd = root) => {
    foreground(cwd);
    expect(await hook()).toMatchObject({ status: 200 });
    const agent = node.terminals.recordAt(terminal.address)!.session;
    expect(agent).not.toBe(session);
    await tick();
    await f.wire.settled();
    return agent;
  };
  const backToShell = () => {
    terminal.foreground = { pid: terminal.pid, name: "zsh", cwd: root };
  };
  const list = async (archived = false) => readResult(await phone.call(opMethod("session/list"), { archived }), OPS["session/list"].result).items;
  const watchExit = async (...ids: string[]) => {
    const cursor = readResult(await phone.call(opMethod("session/list"), {}), OPS["session/list"].result).cursor;
    await watch(phone, "sessions", cursor);
    return async () => {
      await f.wire.waitFor(() => ids.every((id) => node.bridge.engine.session(id)?.state.presence === "exited"));
      await node.bridge.idle();
      await f.scheduler.advanceBy(NODE_TICK_INTERVAL_MS);
      const pending = new Set(ids);
      await phone.peer.waitForNotice!((frame) => {
        if (!isJsonObject(frame) || frame.method !== opMethod("changed")) return false;
        const change = ChangedParamsSchema.parse(frame.params);
        if (change.topic !== "sessions" || !("upserts" in change)) return false;
        for (const entry of change.upserts ?? []) {
          const { summary } = CoveSessionSchema.parse(entry);
          if (summary.archived_at != null) pending.delete(summary.id);
        }
        return !pending.size;
      });
      const archived = (await list(true)).filter(({ summary }) => ids.includes(summary.id));
      expect(archived.map(({ summary }) => summary.id).sort()).toEqual([...ids].sort());
    };
  };
  return { f, hc, node, start, phone, repo, tree, add, workspace, session, terminal, local, tick, errors, hook, foreground, adopt, backToShell, list, watchExit };
}

function withShell(name: string, check: (s: Awaited<ReturnType<typeof openShell>>) => Promise<void>) {
  test(name, async () => {
    const f = await RealHubNodeFixture.create();
    const streams = new FakeByteTransport();
    const hc = new FakeHcServer(streams);
    try {
      const s = await openShell(f, hc, streams);
      try {
        expect(s.terminal).toBeDefined();
        await check(s);
        expect(s.errors).toEqual([]);
      } finally {
        await s.phone.peer.close();
      }
    } finally {
      await f.close();
      hc.stop();
    }
  });
}

withShell("only a verified foreground hook can turn a managed shell into an agent session", async ({ node, hc, session, terminal, foreground, hook }) => {
  await node.terminals.write(session, utf8Encode(`${probeAgent}\r`));
  expect(terminal.inputs.map((i) => utf8Decode(i.bytes))).toEqual([`${probeAgent}\r`]);
  expect(await hook()).toBeUndefined();
  foreground();
  expect(await hook({ subagent: true })).toBeUndefined();
  expect(await hook({}, 301)).toBeUndefined();
  expect(node.bridge.engine.sessions()).toEqual([session]);
  const replies = await Promise.all([hook(), hook()]);
  expect(replies.map((r) => r?.status)).toEqual([200, 200]);
  expect(await hook({ event: "Stop" }, 301)).toBeUndefined();
  expect(node.bridge.engine.sessions()).toHaveLength(2);
  expect(node.terminals.recordAt(terminal.address)).toMatchObject({ agent: probeAgent, shell_session: session, foreground_pid: 200 });
  expect(hc.calls.filter((c) => c.method === "terminal.run")).toHaveLength(1);
  expect(hc.calls.filter((c) => c.method === "terminal.attach")).toHaveLength(1);
});

withShell("subagent hooks reach only the bound foreground session and cannot change its native ID", async ({ node, terminal, adopt, hook }) => {
  const agent = await adopt();
  const delivered: string[] = [];
  const off = node.bridge.onInput((input) => {
    if (input.type === "session_hook") delivered.push(input.session);
  });
  try {
    expect(await hook({ subagent: true, session_id: "other", source: "resume" })).toBeUndefined();
    expect(await hook({ subagent: true, event: "Stop" })).toMatchObject({ status: 200 });
    await node.bridge.idle();
    expect(delivered).toEqual([agent]);
    expect(node.terminals.recordAt(terminal.address)).toMatchObject({ session: agent, native_id: "hand-started" });
    expect(node.bridge.engine.sessions()).toHaveLength(2);
  } finally {
    off();
  }
});

withShell("the client can pair both sessions and only the agent receives input, including after node restart", async ({ f, node, start, workspace, session, terminal, adopt, list, hook }) => {
  const agent = await adopt();
  const live = await list();
  expect(live.find((item) => item.summary.id === session)?.summary.state.presence).toBe("live");
  expect(live.find((item) => item.summary.id === agent)?.summary).toMatchObject({
    agent: { id: probeAgent },
    read_only: false,
    ext: { [COVE_EXT]: { origin: "adopted", shell_session: session } },
  });
  await node.stop();
  // Both the shell and foreground agent can have a symlink in their persisted cwd.
  const records = new TerminalRecords(f.paths.terminalsFile);
  const alias = join(f.homeDir, "project-link");
  await symlink(workspace.path, alias);
  for (const record of await records.load()) await records.upsert({ ...record, cwd: alias });
  const next = await start();
  await f.waitForLinks(next);
  await next.bridge.idle();
  expect(next.terminals.recordAt(terminal.address)?.session).toBe(agent);
  expect(next.launcher.cwdOf(agent)).toBe(workspace.path);
  expect(next.launcher.cwdOf(session)).toBe(workspace.path);
  expect(next.launcher.liveSessionsAt(workspace.path)).toBe(2);
  expect(next.bridge.engine.session(agent)?.run?.writable).toBe(true);
  expect(await hook({ event: "Stop" })).toMatchObject({ status: 200 });
  await next.terminals.write(session, utf8Encode("hidden"));
  await next.terminals.write(agent, utf8Encode("visible"));
  expect(terminal.inputs.map((i) => utf8Decode(i.bytes))).toEqual(["visible"]);
});

withShell("foreground exit archives only the agent and restores the same writable shell", async ({ f, hc, node, session, terminal, adopt, backToShell, list, watchExit, phone }) => {
  const agent = await adopt();
  const archived = await watchExit(agent);
  backToShell();
  await f.scheduler.advanceBy(TERMINAL_FOREGROUND_INTERVAL_MS);
  await archived();
  expect(node.terminals.recordAt(terminal.address)?.session).toBe(session);
  const live = (await list()).map((item) => item.summary.id);
  expect(live).toContain(session);
  expect(live).not.toContain(agent);
  await node.terminals.write(agent, utf8Encode("stale"));
  await node.terminals.write(session, utf8Encode("pwd"));
  expect(terminal.inputs.map((i) => utf8Decode(i.bytes))).toEqual(["pwd"]);
  expect(terminal.state).toBe("live");
  expect(hc.calls.some((c) => c.method === "terminal.kill" || c.method === "terminal.rm")).toBe(false);
  const resumed = readResult(await phone.call(opMethod("session/resume"), { session: agent, request_id: "resume-agent" }), OPS["session/resume"].result);
  expect(resumed.session.ext?.[COVE_EXT]).toMatchObject({ origin: "adopted" });
  expect(resumed.session.ext?.[COVE_EXT]).not.toHaveProperty("shell_session");
  const resumedLive = node.terminals.record(agent);
  expect(resumedLive).toBeDefined();
  expect(resumedLive?.terminal).not.toBe(terminal.address);
  expect(node.terminals.recordAt(terminal.address)?.session).toBe(session);
});

withShell("closing the agent in Cove also ends the shell and its terminal on graceful exit", async ({ hc, node, session, terminal, adopt, backToShell, phone, watchExit }) => {
  const agent = await adopt();
  const archived = await watchExit(agent, session);
  readResult(await phone.call("session/close", { session: agent, mode: "terminate", idempotency_key: "close" }), METHODS["session/close"].result);
  backToShell();
  await node.terminals.checkForegrounds();
  await node.terminals.idle();
  await archived();
  expect(hc.calls.filter((c) => c.method === "terminal.kill")).toHaveLength(1);
  expect(terminal.state).not.toBe("live");
  expect(hc.terminals.has(terminal.address)).toBe(false);
  expect(node.terminals.recordedSessions()).toEqual([]);
});

for (const rollback of [false, true]) {
  const action = rollback ? "rolling back a failed service switch" : "switching service";
  withShell(
    `${action} ends the shell and resumes the same agent in a new managed terminal`,
    async ({ f, hc, node, phone, local, tick, errors, session, terminal, workspace, list, backToShell, watchExit }) => {
      const native = "06c9b0d5-f6ec-4f71-86f8-e4d8776de976";
      terminal.foreground = { pid: 200, name: AGENT_CATALOG[claude.id]!.binary, cwd: workspace.path };
      const body = JSON.stringify({ hook_event_name: "SessionStart", session_id: native, cwd: workspace.path });
      expect(await local.hook({ session_id: session, hook_pid: 201, agent: claude.id, body })).toMatchObject({ status: 200 });
      const agent = node.terminals.recordAt(terminal.address)!.session;
      expect(agent).not.toBe(session);
      await tick();
      await f.wire.settled();
      const service = await addService(phone, "New service", "fixture-switch-1234");
      const choice = { session: agent, service, model: "deepseek-flash" };
      readResult(await phone.call(opMethod("session/switch_service"), choice), OPS["session/switch_service"].result);
      const archived = await watchExit(session);
      if (rollback) {
        const off = hc.onRun((attempt) => {
          off();
          hc.exit(attempt.address, 1);
        });
      }
      const prompt = phone.call("session/prompt", { session: agent, input_id: "switch", parts: [{ type: "text", text: "use new service" }] });
      await f.wire.waitFor(() => !!node.bridge.engine.session(agent)?.close);
      backToShell();
      await node.terminals.checkForegrounds();
      await node.terminals.idle();
      // Publish the exit and the replacement run before querying the list on the client awaiting the prompt.
      await tick();
      await f.wire.waitFor(() => node.bridge.engine.session(agent)?.state.presence === "live");
      await tick();
      const reply = await prompt;
      await archived();
      if (rollback) {
        expectError(reply, "service_switch_failed", { service, reason: "launch_failed" });
        expect(errors.shift()).toMatchObject({ event: "session_launch_failed", session: agent, mode: "resume", code: "launch_failed" });
      } else expect(readResult(reply, METHODS["session/prompt"].result).input_id).toBe("switch");
      await tick();
      await f.wire.settled();
      expect(terminal.state).toBe("finished");
      expect(node.terminals.recordedSessions()).toEqual([agent]);
      const next = hc.terminal(node.terminals.record(agent)!.terminal);
      expect([...hc.terminals.keys()]).toEqual([next.address]);
      expect(next.address).not.toBe(terminal.address);
      expect(next.env.ABP_SESSION_ID).toBe(agent);
      expect(next.argv).toContain("--resume");
      expect(next.argv).toContain(native);
      const live = await list();
      expect(live.some(({ summary }) => summary.id === session)).toBe(false);
      const switched = live.find(({ summary }) => summary.id === agent);
      expect(switched?.service).toBe(rollback ? undefined : service);
      expect(switched?.summary.ext?.[COVE_EXT]).toMatchObject({ origin: "adopted" });
      expect(switched?.summary.ext?.[COVE_EXT]).not.toHaveProperty("shell_session");
    },
  );
}

withShell("cd before starting the agent places it in the actual project and leaves the shell in its original one", async ({ f, node, session, workspace, add, adopt, list }) => {
  const other = join(f.homeDir, "other");
  const cwd = join(other, "docs");
  await mkdir(cwd, { recursive: true });
  const project = await add(other);
  const agent = await adopt(cwd);
  const live = await list();
  expect(live.find((item) => item.summary.id === session)?.summary.workspace?.id).toBe(workspace.id);
  expect(live.find((item) => item.summary.id === agent)?.summary.workspace).toMatchObject({ id: project.id, subdir: "docs" });
  expect(node.launcher.cwdOf(agent)).toBe(cwd);
});

withShell("a new plain directory stays registered and late agent input never reaches the shell", async ({ f, node, session, terminal, adopt, list, backToShell }) => {
  const scratch = join(f.homeDir, "scratch");
  await mkdir(scratch);
  const agent = await adopt(scratch);
  const project = node.repos.getByPath(scratch)!;
  expect(project.source).toBe("discovered");
  expect((await list()).find((item) => item.summary.id === agent)?.summary.workspace?.id).toBe(project.id);
  backToShell();
  await node.terminals.write(agent, utf8Encode("late"));
  await node.terminals.idle();
  expect(terminal.inputs).toHaveLength(0);
  expect(node.terminals.recordAt(terminal.address)?.session).toBe(session);
  expect(node.repos.getByPath(scratch)?.id).toBe(project.id);
});

withShell("an unregistered worktree reached through a symlink discovers its main checkout and uses the foreground branch", async ({ node, repo, tree, adopt, list, backToShell }) => {
  await mkdir(repo);
  await mkdir(tree);
  const alias = `${tree}-link`;
  await symlink(tree, alias);
  const agent = await adopt(alias);
  const project = node.repos.getByPath(repo)!;
  expect(project.source).toBe("discovered");
  expect(node.repos.getByPath(tree)).toBeUndefined();
  expect(node.terminals.record(agent)?.cwd).toBe(tree);
  expect(node.launcher.liveSessionsAt(tree)).toBe(1);
  expect((await list()).find((item) => item.summary.id === agent)?.summary.workspace).toMatchObject({
    id: project.id,
    branch: "feat/topic",
    worktree: { name: "topic", primary: false },
  });
  backToShell();
  await node.terminals.checkForegrounds();
  expect(node.repos.getByPath(repo)?.id).toBe(project.id);
});

withShell("a quick relaunch with the same native ID cannot reuse the exited foreground process", async ({ node, hc, session, terminal, adopt, hook }) => {
  const agent = await adopt();
  terminal.foreground = { ...terminal.foreground!, pid: 300 };
  expect(await hook({}, 301)).toMatchObject({ status: 200 });
  const next = node.terminals.recordAt(terminal.address)!;
  expect(next).toMatchObject({ agent: probeAgent, shell_session: session, foreground_pid: 300 });
  expect(next.session).not.toBe(agent);
  expect(node.bridge.engine.session(agent)?.state.presence).toBe("exited");
  expect(node.bridge.engine.session(next.session)?.state.presence).toBe("live");
  expect(hc.calls.filter((c) => c.method === "terminal.attach")).toHaveLength(1);
});

withShell("ending the terminal while the foreground agent is still running closes each session once", async ({ hc, node, session, adopt, watchExit }) => {
  const agent = await adopt();
  const archived = await watchExit(agent, session);
  await node.terminals.end(agent);
  await archived();
  expect(hc.calls.filter((c) => c.method === "terminal.kill")).toHaveLength(1);
  expect(node.terminals.recordedSessions()).toEqual([]);
});
