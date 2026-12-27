// A scheduled task that works in one session and closes it, through the production gateway, node and bridge. Only the
// agent and the terminal server are simulated.
import { expect, test } from "bun:test";
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { JsonObject } from "@agent-bridge/protocol";

import { CliSocketClient } from "../../src/cli/client.js";
import { sessionFacts } from "../../src/hub/db/repos/sessions.js";
import { OPS, opMethod } from "../../src/ops/index.js";
import { LIMITER_PRUNE_INTERVAL_MS, NODE_TICK_INTERVAL_MS } from "../../src/shared/constants.js";
import { publishSummaries } from "../hub/admin/single-machine-fixtures.js";
import { fakeHerdrCoreHost } from "../hub/admin/single-machine-host.js";
import { probeAgent, RealHubNodeFixture } from "../node/real-hub-fixture.js";
import { INTEGRATION_TIMEOUT_MS } from "../support/timeouts.js";
import { readResult } from "./case.js";
import { ids } from "./fixtures.js";

const PROMPT = "Check the build";

test(
  "the first run opens the session and closes it, the next one resumes it with its message",
  async () => {
    await using resources = new AsyncDisposableStack();
    const f = await RealHubNodeFixture.create();
    resources.defer(() => f.close());
    const hc = fakeHerdrCoreHost(f.clock, f.scheduler);
    resources.defer(() => hc.dispose());
    await f.startHub();
    const project = join(f.homeDir, "project");
    await mkdir(project);
    const node = await f.startNode({
      wrapTerminalHost: () => hc.host,
      configure: async (runtime) => {
        await runtime.repos.register(project, "added", ids.plainWorkspace);
      },
      catalog: { [probeAgent]: { id: probeAgent, name: "Echo", binary: "echo-agent", versionArgs: ["--version"], installable: false } },
      runner: {
        async exec(binary: string) {
          return { exitCode: binary === "echo-agent" ? 0 : 127, stdout: binary === "echo-agent" ? "1.0.0" : "", stderr: "" };
        },
      },
    });
    await f.waitForLinks(node);
    let desk = await f.openOwner();
    const local = new CliSocketClient({ socketPath: f.paths.cliSocketFile, transport: f.unix, scheduler: f.scheduler });
    const transcript = join(f.homeDir, ".echo", "sessions", "conversation.jsonl");
    await mkdir(dirname(transcript), { recursive: true });

    const made = await desk.call(opMethod("task/create"), {
      request_id: "make",
      name: "Nightly check",
      triggers: [{ kind: "schedule", rule: { kind: "daily", time: "03:00" }, timezone: "UTC" }],
      action: { kind: "create", device: ids.personalDevice, agent: probeAgent, workspace: ids.plainWorkspace, new_worktree: false, config: {}, prompt: PROMPT, attachments: [] },
      same_session: true,
      close_session: true,
    });
    const { task } = readResult(made, OPS["task/create"].result);
    const latest = async () => readResult(await desk.call(opMethod("task/runs"), { task: task.id, limit: 1 }), OPS["task/runs"].result).items[0]!;
    const settled = async () => {
      await publishSummaries(node, f.scheduler);
      await node.store.flush();
      await f.wire.settled();
      await f.hub.idle();
    };

    /** One run: the agent starts, gets the message, answers and is done. */
    async function runOnce(request: string): Promise<string> {
      readResult(await desk.call(opMethod("task/run"), { request_id: request, task: task.id }), OPS["task/run"].result);
      let session = (await latest()).session;
      // Resuming takes more steps between the hub and the node than creating; the limit only stops a launch that never comes.
      for (let step = 0; session === undefined && step < 100; step++) {
        await f.scheduler.advanceBy(NODE_TICK_INTERVAL_MS);
        await f.wire.settled();
        await node.bridge.idle();
        session = (await latest()).session;
      }
      if (session === undefined) throw new Error(`the run has no session: ${JSON.stringify(await latest())}`);
      await hc.waitForStart(session);
      const hook = (event: string, fields: JsonObject = {}) => local.hook({ session_id: session, agent: probeAgent, body: JSON.stringify({ event, session_id: session, ...fields }) });
      if (request === "first") await writeFile(transcript, `${JSON.stringify({ type: "session", id: session })}\n`);
      expect((await hook("SessionStart", { transcript_path: transcript }))?.status).toBe(200);
      hc.output(session, "\x1b[2J\x1b[H> ");
      await settled();
      await f.scheduler.advanceBy(NODE_TICK_INTERVAL_MS);
      await hc.waitForInput(session, `${PROMPT}\r`);
      expect((await hook("UserPromptSubmit", { prompt: PROMPT }))?.status).toBe(200);
      await appendFile(transcript, `${JSON.stringify({ type: "agent", id: request, text: `Done ${request}.` })}\n`);
      await node.bridge.fileChanged(transcript);
      expect((await hook("Stop"))?.status).toBe(200);
      await settled();
      expect(await latest()).toMatchObject({ state: "ok", session, summary: `Done ${request}.` });
      return session;
    }

    const session = await runOnce("first");
    expect((await sessionFacts(f.db, session))?.archived).toBe(false);
    // What the hub does every minute. The desktop's connection does not outlive it.
    await f.scheduler.advanceBy(LIMITER_PRUNE_INTERVAL_MS);
    desk = await f.openOwner();
    await settled();
    const ended = Promise.withResolvers<void>();
    const off = node.bridge.onInput((input) => {
      if (input.type === "close_session" && input.session === session) ended.resolve();
    });
    hc.exit(session);
    await ended.promise;
    off();
    await settled();
    expect((await sessionFacts(f.db, session))?.archived).toBe(true);
    const closed = await f.db.query("select actor, error_name from audit_log where op = 'session/close' and session_id = $1", [session]);
    expect(closed.rows).toEqual([expect.objectContaining({ error_name: null })]);

    expect(await runOnce("second")).toBe(session);
    expect((await sessionFacts(f.db, session))?.archived).toBe(false);
  },
  INTEGRATION_TIMEOUT_MS,
);
