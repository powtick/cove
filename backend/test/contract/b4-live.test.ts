// B4 across real hub dispatch, the aggregator, NodeRuntime and the production terminal layer.
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isJsonObject, METHODS, utf8Encode } from "@agent-bridge/protocol";

import { ControlRequestError } from "../../src/node/hub-link/control.js";
import { ChangedParamsSchema, CoveSessionSchema, OPS, opMethod, SessionLaunchProgressSchema, worktreeNameFor } from "../../src/ops/index.js";
import type { CommandRunner } from "../../src/platform/process.js";
import { NODE_TICK_INTERVAL_MS } from "../../src/shared/constants.js";
import { createLogger } from "../../src/shared/log.js";
import { fakeHerdrCoreHost } from "../hub/admin/single-machine-host.js";
import { probeAgent, RealHubNodeFixture } from "../node/real-hub-fixture.js";
import type { FakeStartRequest } from "../node/terminal-hosts/fake-host.js";
import { expectError, readResult } from "./case.js";
import { branch, ids, now } from "./fixtures.js";
import { peerCli } from "./peer-cli.js";
import { type Subscriber, watch } from "./topics.js";

function fixtureHome(f: RealHubNodeFixture) {
  return join(realpathSync(f.homeDir), ".cove", "topics", ids.topic);
}

function launchProgress(client: Subscriber) {
  return client.peer.drain().flatMap((frame) => (isJsonObject(frame) && frame.method === opMethod("session/launch_progress") ? [SessionLaunchProgressSchema.parse(frame.params)] : []));
}

function git(args: readonly string[]) {
  const result = spawnSync("git", args, {
    encoding: "utf8",
    env: {
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_TERMINAL_PROMPT: "0",
      GIT_AUTHOR_NAME: "Cove Fixture",
      GIT_AUTHOR_EMAIL: "fixture@example.invalid",
      GIT_COMMITTER_NAME: "Cove Fixture",
      GIT_COMMITTER_EMAIL: "fixture@example.invalid",
      GIT_AUTHOR_DATE: now,
      GIT_COMMITTER_DATE: now,
    },
  });
  return { exitCode: result.status ?? 127, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

function initRepo(path: string) {
  mkdirSync(path);
  expect(git(["-C", path, "init", "-b", "main"]).exitCode).toBe(0);
  writeFileSync(join(path, "readme.txt"), "B4 fixture\n");
  expect(git(["-C", path, "add", "readme.txt"]).exitCode).toBe(0);
  expect(git(["-C", path, "commit", "-m", "fixture"]).exitCode).toBe(0);
}

function worktreeFixture(f: RealHubNodeFixture) {
  const repo = join(f.homeDir, "repo");
  initRepo(repo);
  let adds = 0;
  const runner: CommandRunner = {
    async exec(program, args) {
      if (program !== "git") return { exitCode: 127, stdout: "", stderr: "", notFound: true };
      if (args[2] === "worktree" && args[3] === "add") adds++;
      return git(args);
    },
  };
  return { repo, runner, adds: () => adds };
}

describe("B4 real node and hub", () => {
  let current: RealHubNodeFixture | undefined;

  beforeEach(async () => {
    current = await RealHubNodeFixture.create();
  });

  afterEach(async () => {
    const f = current;
    current = undefined;
    await f?.close();
  });

  test("runs online with early launch parameters, denies another node, and archives on exit", async () => {
    const f = current!;
    const project = join(f.homeDir, "project");
    const subdir = join(project, "docs");
    mkdirSync(subdir, { recursive: true });
    const spawn = Promise.withResolvers<FakeStartRequest>();
    const observed = Promise.withResolvers<{ session: string; launchId: string; inFlight: boolean }>();
    const release = Promise.withResolvers<void>();
    await f.startHub();
    f.wire.beforeNodeFrame = (device, frame) => {
      if (device !== ids.personalDevice || frame.type !== "launch_params" || typeof frame.launch_id !== "string") return undefined;
      observed.resolve({ session: frame.session, launchId: frame.launch_id, inFlight: f.hub.launches.find(frame.launch_id) !== undefined });
      return release.promise;
    };
    const node = await f.startNode({
      configure: async (node) => {
        await node.repos.register(project, "added", ids.plainWorkspace);
      },
      beforeSpawn: (request) => {
        spawn.resolve(request);
      },
    });
    const other = await f.startNode({ identity: { device: ids.otherDevice, host: ids.otherHost } });
    await Promise.all([f.waitForLinks(node), f.waitForLinks(other)]);
    await f.wire.settled();

    const client = await f.openOwner();
    const launchFinished = Promise.withResolvers<{ session: string; ok: boolean }>();
    const closed = Promise.withResolvers<string>();
    const exited = Promise.withResolvers<string>();
    const offInput = node.bridge.onInput((input) => {
      if (input.type === "launch_result") launchFinished.resolve(input);
      if (input.type === "close_session") closed.resolve(input.session);
    });
    const offOutput = node.bridge.onOutput((output) => {
      if (output.type === "put_summary" && output.summary.state.presence === "exited") exited.resolve(output.summary.id);
    });
    // A successful launch can reach the caller before the independent summary write reaches the hub.
    const allowSummary = Promise.withResolvers<void>();
    const query = f.db.query.bind(f.db);
    const holdSummary = spyOn(f.db, "query").mockImplementation(async (sql, params) => {
      if (sql.includes("insert into abp_summaries")) await allowSummary.promise;
      return query(sql, params);
    });
    const create = client.call(opMethod("session/create"), {
      request_id: ids.request,
      device: ids.personalDevice,
      agent: probeAgent,
      place: { workspace: ids.plainWorkspace },
      subdir: "docs",
    });
    try {
      const early = await Promise.race([
        observed.promise,
        create.then((reply) => {
          throw new Error("create replied before the launch query: " + JSON.stringify(reply));
        }),
      ]);
      expect(early.inFlight).toBe(true);
      const observer = await f.openOwner();
      try {
        expectError(await observer.call(opMethod("repo/remove"), { workspace: ids.plainWorkspace }), "repo_has_sessions", { sessions: 1 });
      } finally {
        await observer.peer.close();
      }

      const forbidden = await other.control.requestLaunchParams({ session: early.session, launch_id: early.launchId }).catch((error: unknown) => {
        if (!(error instanceof ControlRequestError)) throw error;
        return error.nodeError;
      });
      expect(forbidden).toMatchObject({ name: "forbidden" });
      expect(launchProgress(client)).toEqual([{ request_id: ids.request, stage: "creating_session" }]);

      release.resolve();
      const started = await spawn.promise;
      const session = started.session;
      if (session === undefined) throw new Error("the terminal start reported no session");
      expect(session).toBe(early.session);
      expect(started.cwd).toBe(subdir);
      expect(f.wire.down.some((frame) => frame.type === "launch_params_result" && frame.ok === true && frame.result?.subdir === "docs")).toBe(true);
      const created = readResult(await create, OPS["session/create"].result);
      expect(created.session.id).toBe(session);
      expect(launchProgress(client)).toEqual([{ request_id: ids.request, stage: "starting_agent", agent: probeAgent }]);

      const launched = await launchFinished.promise;
      expect(launched).toMatchObject({ session, ok: true });
      expect(f.hub.launches.find(early.launchId)).toBeUndefined();
      expect((await query("select id from sessions where id = $1 and not exists (select from abp_summaries where session = $1)", [session])).rows).toEqual([{ id: session }]);
      expectError(await client.call(opMethod("repo/remove"), { workspace: ids.plainWorkspace }), "repo_has_sessions", { sessions: 1 });
      expect(f.wire.down.some((frame) => frame.type === "op_call" && frame.op === "repo/remove")).toBe(false);
      allowSummary.resolve();
      const nested = readResult(await client.call(opMethod("repo/add"), { device: ids.personalDevice, path: subdir }), OPS["repo/add"].result);
      readResult(await client.call(opMethod("repo/remove"), { workspace: nested.workspace.id }), OPS["repo/remove"].result);
      await node.bridge.onSessionHook(session, utf8Encode(JSON.stringify({ event: "SessionStart", session_id: session })));
      const beforeExit = readResult(await client.call(opMethod("session/list"), {}), OPS["session/list"].result);
      await watch(client, "sessions", beforeExit.cursor);
      f.exitTerminal(session);
      expect(await closed.promise).toBe(session);
      // Bridge coalesces summary updates until the next clock tick.
      await f.scheduler.advanceBy(NODE_TICK_INTERVAL_MS);
      expect(await exited.promise).toBe(session);
      // The local exit summary is not a barrier for the hub's archive projection.
      if (client.peer.waitForNotice === undefined) throw new Error("the fixture could not observe session changes");
      await client.peer.waitForNotice((frame) => {
        if (!isJsonObject(frame) || frame.method !== opMethod("changed")) return false;
        const change = ChangedParamsSchema.parse(frame.params);
        if (change.topic !== "sessions" || !("upserts" in change)) return false;
        return (change.upserts ?? []).some((item) => {
          const { summary } = CoveSessionSchema.parse(item);
          return summary.id === session && summary.archived_at != null;
        });
      });
      const archivedAt = new Date(f.clock.now()).toISOString();
      const archived = readResult(await client.call(opMethod("session/list"), { archived: true }), OPS["session/list"].result);
      expect(archived.items.find((item) => item.summary.id === session)?.summary.archived_at).toBe(archivedAt);
      readResult(await client.call(opMethod("repo/remove"), { workspace: ids.plainWorkspace }), OPS["repo/remove"].result);
      expect(readResult(await client.call(opMethod("session/resume_preview"), { session }), OPS["session/resume_preview"].result).needs).toBe("ready");
      expect(node.repos.list().map((w) => w.path)).toEqual([fixtureHome(f)]);
      readResult(await client.call(opMethod("session/resume"), { request_id: "resume-plain", session }), OPS["session/resume"].result);
      expect(launchProgress(client)).toEqual([{ request_id: "resume-plain", stage: "resuming_session" }]);
      expect(node.launcher.cwdOf(session)).toBe(subdir);
      const reimported = node.repos.getByPath(project);
      expect(reimported?.source).toBe("discovered");
      expect(reimported?.id).not.toBe(ids.plainWorkspace);
      expect((await query("select workspace_id from sessions where id = $1", [session])).rows).toEqual([{ workspace_id: reimported?.id }]);
    } finally {
      allowSummary.resolve();
      holdSummary.mockRestore();
      offInput();
      offOutput();
      release.resolve();
      await create.catch(() => undefined);
      await client.peer.close();
    }
  });

  test("repo/remove publishes the removal and shifted positions, preserves Git and appends a new import", async () => {
    const f = current!;
    const { repo, runner } = worktreeFixture(f);
    const notes = join(f.homeDir, "notes");
    mkdirSync(notes);
    await f.startHub();
    const node = await f.startNode({ runner });
    await f.waitForLinks(node);
    const client = await f.openOwner();
    try {
      const device = ids.personalDevice;
      const add = async (path: string) => readResult(await client.call(opMethod("repo/add"), { device, path }), OPS["repo/add"].result).workspace;
      const list = async () => readResult(await client.call(opMethod("worktree/list"), { device }), OPS["worktree/list"].result);
      await f.wire.waitFor(() => node.worktrees.latest.some((w) => w.home_topic === ids.topic));
      await f.wire.settled();
      const homes = (await list()).items;
      expect(homes).toMatchObject([{ home_topic: ids.topic, path: fixtureHome(f) }]);
      const home = homes[0]!;
      expect(home).not.toHaveProperty("position");
      const project = await add(repo);
      expect(project.position).toBe(0);
      const other = await add(notes);
      await f.wire.settled();
      const before = await list();
      expect(before.items.map((w) => [w.id, w.position])).toEqual([
        [project.id, 0],
        [other.id, 1],
        [home.id, undefined],
      ]);
      await watch(client, "worktrees", before.cursor);
      const remove = (workspace: string) => client.call(opMethod("repo/remove"), { workspace });
      expect(readResult(await remove(project.id), OPS["repo/remove"].result)).toEqual({});
      await client.peer.waitForNotice!((m) => {
        if (!isJsonObject(m) || m.method !== opMethod("changed")) return false;
        const change = ChangedParamsSchema.parse(m.params);
        if (change.topic !== "worktrees" || !("removes" in change) || !change.removes?.includes(project.id)) return false;
        expect(change.upserts).toMatchObject([
          { id: other.id, position: 0 },
          { id: home.id, home_topic: ids.topic },
        ]);
        expect(change.upserts?.[1]).not.toHaveProperty("position");
        return true;
      });
      await node.repos.load();
      expect(node.repos.list().map((w) => w.id)).toEqual([other.id, home.id]);
      expect(git(["-C", repo, "show", "HEAD:readme.txt"]).stdout).toBe("B4 fixture\n");
      expectError(await remove(project.id), "not_found");
      const imported = await add(repo);
      expect(imported.id).not.toBe(project.id);
      await f.wire.settled();
      expect((await list()).items.map((w) => [w.id, w.position])).toEqual([
        [other.id, 0],
        [imported.id, 1],
        [home.id, undefined],
      ]);
      await node.stop();
      await f.wire.settled();
      expectError(await remove(other.id), "host_unreachable");
    } finally {
      await client.peer.close();
    }
  });

  test.each(["switched", "checkout", "main", "new_branch", "reimport", "rediscover"] as const)("resumes an archive in the resolved checkout: %s", async (choice) => {
    const f = current!;
    const { repo, runner } = worktreeFixture(f);
    const hc = fakeHerdrCoreHost(f.clock, f.scheduler);
    await f.startHub();
    const node = await f.startNode({ runner, wrapTerminalHost: () => hc.host });
    await f.waitForLinks(node);
    const client = await f.openOwner();
    try {
      const device = ids.personalDevice;
      const { workspace } = readResult(await client.call(opMethod("repo/add"), { device, path: repo }), OPS["repo/add"].result);
      const created = readResult(
        await client.call(opMethod("session/create"), {
          request_id: "create-topic",
          device,
          agent: probeAgent,
          place: { new_worktree: { workspace: workspace.id, name: "topic", branch: { new: "feat/topic" } } },
        }),
        OPS["session/create"].result,
      );
      const session = created.session.id;
      expect(launchProgress(client)).toEqual([
        { request_id: "create-topic", stage: "creating_session" },
        { request_id: "create-topic", stage: "creating_worktree", worktree_name: "topic" },
        { request_id: "create-topic", stage: "starting_agent", agent: probeAgent },
      ]);
      const tree = created.worktree!;
      expect((await hc.waitForStart(session)).cwd).toBe(tree.path);
      if (choice === "rediscover") {
        expectError(await client.call(opMethod("repo/remove"), { workspace: workspace.id }), "repo_has_sessions", { sessions: 1 });
        expect(f.wire.down.some((frame) => frame.type === "op_call" && frame.op === "repo/remove")).toBe(false);
      }
      await node.bridge.onSessionHook(session, utf8Encode(JSON.stringify({ event: "SessionStart", session_id: session })));
      const list = readResult(await client.call(opMethod("session/list"), {}), OPS["session/list"].result);
      await watch(client, "sessions", list.cursor);
      const exit = Promise.withResolvers<void>();
      const off = node.bridge.onInput((i) => {
        if (i.type === "close_session" && i.session === session) exit.resolve();
      });
      hc.exit(session);
      await exit.promise;
      off();
      await node.bridge.idle();
      await f.scheduler.advanceBy(NODE_TICK_INTERVAL_MS);
      await client.peer.waitForNotice!((m) => {
        if (!isJsonObject(m) || m.method !== opMethod("changed")) return false;
        const change = ChangedParamsSchema.parse(m.params);
        return (
          change.topic === "sessions" &&
          "upserts" in change &&
          !!change.upserts?.some((entry) => {
            const { summary } = CoveSessionSchema.parse(entry);
            return summary.id === session && summary.archived_at != null;
          })
        );
      });
      const chooseLocation = choice === "main" || choice === "new_branch";
      const removeProject = choice === "reimport" || choice === "rediscover";
      if (choice === "switched") expect(git(["-C", tree.path, "switch", "-c", "feat/next"]).exitCode).toBe(0);
      else if (choice !== "reimport") {
        expectError(await client.call(opMethod("worktree/remove"), { worktree: tree.id }), "forbidden");
        await peerCli(f, repo)(["worktree", "rm", choice === "checkout" ? tree.name : tree.id]);
        expect(existsSync(tree.path)).toBe(false);
      }
      if (removeProject) readResult(await client.call(opMethod("repo/remove"), { workspace: workspace.id }), OPS["repo/remove"].result);
      if (choice === "reimport") {
        expect(existsSync(tree.path)).toBe(true);
        readResult(await client.call(opMethod("repo/add"), { device, path: repo }), OPS["repo/add"].result);
      }
      if (chooseLocation) expect(git(["-C", repo, "branch", "-D", "feat/topic"]).exitCode).toBe(0);
      const preview = readResult(await client.call(opMethod("session/resume_preview"), { session }), OPS["session/resume_preview"].result);
      expect(preview).toMatchObject(
        choice === "switched" || choice === "reimport" ? { needs: "ready", device_online: true } : { needs: chooseLocation ? "location" : "checkout", branch: "feat/topic", device_online: true },
      );
      if (choice === "rediscover") expect(node.repos.list().map((w) => w.path)).toEqual([fixtureHome(f)]);
      if (choice === "new_branch") {
        expect(existsSync(tree.path)).toBe(false);
        expect(git(["-C", repo, "show-ref", "--verify", "--quiet", "refs/heads/feat/topic"]).exitCode).toBe(1);
      }
      await f.wire.settled();
      const archived = readResult(await client.call(opMethod("session/list"), { archived: true, session }), OPS["session/list"].result);
      expect(archived.items[0]).toMatchObject({ branch_gone: chooseLocation, worktree: { id: tree.id, path: tree.path, branch: "feat/topic" } });
      const resume = { request_id: "resume-topic", session, ...(chooseLocation ? { location: choice } : {}) };
      const resumed = readResult(await client.call(opMethod("session/resume"), resume), OPS["session/resume"].result);
      expect(resumed.session.id).toBe(session);
      expect(node.launcher.cwdOf(session)).toBe(choice === "main" ? repo : tree.path);
      const current = node.worktrees.latest.find((w) => w.path === repo)!;
      if (removeProject) {
        expect(current.id).not.toBe(workspace.id);
        expect(node.repos.list()).toMatchObject([{ path: repo, source: choice === "reimport" ? "added" : "discovered" }, { path: fixtureHome(f) }]);
      } else expect(current.id).toBe(workspace.id);
      const currentTree = current.worktrees.find((w) => w.path === (choice === "main" ? repo : tree.path))!;
      if (!removeProject && choice !== "main") expect(currentTree.id).toBe(tree.id);
      expect(resumed.session.workspace).toMatchObject({
        id: current.id,
        name: workspace.name,
        branch: choice === "switched" ? "feat/next" : currentTree.branch,
        worktree: { id: currentTree.id, primary: currentTree.main },
      });
      if (choice === "switched") expect(resumed.session.ext?._cove).toMatchObject({ checkout: { path: tree.path, branch: "feat/next" } });
      const view = readResult(await client.call("session/subscribe", { session, tail_turns: 0 }), METHODS["session/subscribe"].result);
      expect(view.mode === "snapshot" && view.snapshot.session.workspace?.worktree?.id).toBe(currentTree.id);
      expect(readResult(await client.call(opMethod("session/resume"), resume), OPS["session/resume"].result)).toEqual(resumed);
      expect(launchProgress(client)).toEqual([{ request_id: resume.request_id, stage: "resuming_session" }]);
    } finally {
      await client.peer.close();
      await node.stop();
      hc.dispose();
    }
  });

  test("resumes an archived session whose node restarted since it closed", async () => {
    const f = current!;
    const project = join(f.homeDir, "project");
    mkdirSync(project, { recursive: true });
    const hc = fakeHerdrCoreHost(f.clock, f.scheduler);
    await f.startHub();
    const node = await f.startNode({ wrapTerminalHost: () => hc.host });
    await f.waitForLinks(node);
    const client = await f.openOwner();
    try {
      const device = ids.personalDevice;
      const { workspace } = readResult(await client.call(opMethod("repo/add"), { device, path: project }), OPS["repo/add"].result);
      const created = readResult(
        await client.call(opMethod("session/create"), {
          request_id: "create-restart",
          device,
          agent: probeAgent,
          place: { workspace: workspace.id },
        }),
        OPS["session/create"].result,
      );
      const session = created.session.id;
      await hc.waitForStart(session);
      await node.bridge.onSessionHook(session, utf8Encode(JSON.stringify({ event: "SessionStart", session_id: session })));
      const list = readResult(await client.call(opMethod("session/list"), {}), OPS["session/list"].result);
      await watch(client, "sessions", list.cursor);
      const closed = Promise.withResolvers<string>();
      const off = node.bridge.onInput((i) => {
        if (i.type === "close_session" && i.session === session) closed.resolve(i.session);
      });
      hc.exit(session);
      await closed.promise;
      off();
      await node.bridge.idle();
      await f.scheduler.advanceBy(NODE_TICK_INTERVAL_MS);
      if (client.peer.waitForNotice === undefined) throw new Error("the fixture could not observe session changes");
      await client.peer.waitForNotice((frame) => {
        if (!isJsonObject(frame) || frame.method !== opMethod("changed")) return false;
        const change = ChangedParamsSchema.parse(frame.params);
        if (change.topic !== "sessions" || !("upserts" in change)) return false;
        return (change.upserts ?? []).some((item) => {
          const { summary } = CoveSessionSchema.parse(item);
          return summary.id === session && summary.archived_at != null;
        });
      });
      await f.wire.settled();
      await node.stop();
      await f.wire.settled();
      const restarted = await f.startNode({ wrapTerminalHost: () => hc.reconnect() });
      await f.waitForLinks(restarted);
      expect(restarted.bridge.engine.session(session)).toBeUndefined();
      expect(readResult(await client.call(opMethod("session/resume_preview"), { session }), OPS["session/resume_preview"].result).needs).toBe("ready");
      const resumed = readResult(await client.call(opMethod("session/resume"), { request_id: "resume-restart", session }), OPS["session/resume"].result);
      expect(resumed.session.id).toBe(session);
      expect(restarted.launcher.cwdOf(session)).toBe(project);
    } finally {
      await client.peer.close();
      hc.dispose();
    }
  });

  test("takes back a worktree nothing touched when its launch fails: no directory, no branch, not in the hub's list", async () => {
    const f = current!;
    const { repo, runner, adds } = worktreeFixture(f);
    await f.startHub();
    const node = await f.startNode({
      runner,
      configure: async (node) => {
        await node.repos.register(repo, "added", ids.workspace);
      },
    });
    await f.waitForLinks(node);
    await f.wire.settled();

    const client = await f.openOwner();
    try {
      const params = { request_id: ids.request, device: ids.personalDevice, agent: "fixture-unavailable", place: { new_worktree: { workspace: ids.workspace, branch: { new: branch } } } };
      const first = await client.call(opMethod("session/create"), params);
      expect(launchProgress(client)).toEqual([
        { request_id: ids.request, stage: "creating_session" },
        { request_id: ids.request, stage: "creating_worktree", worktree_name: worktreeNameFor(ids.request) },
      ]);
      // The start's own error: the node does not know this agent.
      expectError(first, "invalid_params");
      expect(adds()).toBe(1);
      const discards = f.wire.down.flatMap((frame) => (frame.type === "op_call" && frame.op === "worktree/discard" ? [frame.params] : []));
      expect(discards).toEqual([{ made_by: `${ids.request}/worktree` }]);
      expect(git(["-C", repo, "worktree", "list", "--porcelain"]).stdout).not.toContain("worktrees");
      expect(git(["-C", repo, "branch", "--list", branch]).stdout).toBe("");
      const list = readResult(await client.call(opMethod("worktree/list"), { device: ids.personalDevice }), OPS["worktree/list"].result);
      expect(list.items.flatMap((workspace) => workspace.worktrees).filter((worktree) => worktree.branch === branch)).toEqual([]);
      expect(f.terminalCount).toBe(0);
    } finally {
      await client.peer.close();
    }
  });

  test("keeps the one real worktree when it was touched, its launch fails and the request is repeated", async () => {
    const f = current!;
    const { repo, runner, adds } = worktreeFixture(f);
    await f.startHub();
    // Something writes in the new worktree before the hub hears it was made.
    f.wire.beforeNodeFrame = (_device, frame) => {
      if (frame.type !== "op_call_result" || !frame.ok) return undefined;
      const made = OPS["worktree/create"].result.safeParse(frame.result);
      if (made.success) writeFileSync(join(made.data.worktree.path, "notes.txt"), "touched\n");
      return undefined;
    };
    const node = await f.startNode({
      runner,
      configure: async (node) => {
        await node.repos.register(repo, "added", ids.workspace);
      },
    });
    await f.waitForLinks(node);
    await f.wire.settled();

    const client = await f.openOwner();
    try {
      const params = { request_id: ids.request, device: ids.personalDevice, agent: "fixture-unavailable", place: { new_worktree: { workspace: ids.workspace, branch: { new: branch } } } };
      const call = () => client.call(opMethod("session/create"), params);
      const first = await call();
      expectError(first, "worktree_created_session_failed", { worktree: { branch } });
      const kept = first.error?.data.worktree;
      if (kept === undefined) throw new Error("the failed launch did not return its worktree");
      const repeated = await call();
      expect(repeated.error).toEqual(first.error);
      expect(adds()).toBe(1);
      const keys = f.wire.down.flatMap((frame) => (frame.type === "op_call" && frame.op === "worktree/create" ? [frame.request_id] : []));
      expect([...new Set(keys)]).toEqual([`${ids.request}/worktree`]);
      const list = readResult(await client.call(opMethod("worktree/list"), { device: ids.personalDevice }), OPS["worktree/list"].result);
      const matches = list.items.flatMap((workspace) => workspace.worktrees).filter((worktree) => worktree.branch === branch);
      expect(matches.map((tree) => tree.id)).toEqual([kept.id]);
      expect(existsSync(matches[0]!.path)).toBe(true);
      expect(f.terminalCount).toBe(0);
    } finally {
      await client.peer.close();
    }
  });

  test("settles a terminal start refusal as failure, then starts in the same worktree on retry", async () => {
    const f = current!;
    const { repo, runner, adds } = worktreeFixture(f);
    await f.startHub();
    const launched = Promise.withResolvers<{ ok: boolean; reason?: string | undefined }>();
    let attempts = 0;
    let refuseSpawn = true;
    const node = await f.startNode({
      runner,
      log: createLogger({
        now: () => f.clock.now(),
        minLevel: "error",
        write: (line) => {
          if (JSON.parse(line).event !== "session_launch_failed") f.wire.fail(new Error(line));
        },
      }),
      configure: async (node) => {
        await node.repos.register(repo, "added", ids.workspace);
        node.bridge.onInput((input) => {
          if (input.type === "launch_result") launched.resolve(input);
        });
      },
      beforeSpawn: (request) => {
        attempts++;
        if (!refuseSpawn) return;
        // The refused start had already written in the worktree, so it stays for the retry.
        if (request.cwd !== undefined) writeFileSync(join(request.cwd, "started.txt"), "");
        throw new Error("fixture terminal host refused to start");
      },
    });
    await f.waitForLinks(node);
    await f.wire.settled();
    const client = await f.openOwner();
    try {
      const params = { request_id: ids.request, device: ids.personalDevice, agent: probeAgent, place: { new_worktree: { workspace: ids.workspace, branch: { new: branch } } } };
      const call = () => client.call(opMethod("session/create"), params);
      const first = await call();
      expectError(first, "worktree_created_session_failed", { worktree: { branch } });
      expect(await launched.promise).toMatchObject({ ok: false, reason: "launch_failed" });
      const kept = first.error?.data.worktree;
      if (kept === undefined) throw new Error("the terminal start refusal did not return its worktree");
      expect(f.terminalCount).toBe(0);
      refuseSpawn = false;

      const repeated = readResult(await call(), OPS["session/create"].result);
      expect(repeated.worktree?.id).toBe(kept.id);
      expect(repeated.session.state.presence).toBe("live");
      expect(existsSync(kept.path)).toBe(true);
      expect(f.terminalCount).toBe(1);
      expect(attempts).toBe(2);
      expect(adds()).toBe(1);
      const stored = readResult(await client.call(opMethod("request/get"), { request_id: ids.request }), OPS["request/get"].result);
      expect(stored).toMatchObject({ state: "done", result: { session: { id: repeated.session.id } } });
    } finally {
      await client.peer.close();
    }
  });
});
