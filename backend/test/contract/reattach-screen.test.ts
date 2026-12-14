import { expect, test } from "bun:test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { TESTED_VERSIONS as agyVersions } from "@agent-bridge/adapter-agy";
import { TESTED_VERSIONS as claudeVersions } from "@agent-bridge/adapter-claude-code";
import { METHODS, utf8Encode } from "@agent-bridge/protocol";
import { AGENT_CATALOG } from "../../src/node/agents/catalog.js";
import { OPS, opMethod } from "../../src/ops/index.js";
import { DEFAULT_AGENT_ADAPTERS } from "../../src/shared/agent-adapters.js";
import { AGENT_STARTUP_TIMEOUT_MS } from "../../src/shared/constants.js";
import { fakeHerdrCoreHost } from "../hub/admin/single-machine-host.js";
import { RealHubNodeFixture } from "../node/real-hub-fixture.js";
import { readResult } from "./case.js";
import { ids, modelAgent } from "./fixtures.js";

async function reattach(resources: AsyncDisposableStack, agent: string, lines: string[]) {
  const f = await RealHubNodeFixture.create();
  const hc = fakeHerdrCoreHost(f.clock, f.scheduler);
  resources.defer(() => hc.dispose());
  resources.defer(() => f.close());
  await f.startHub();
  const project = join(f.homeDir, "project");
  await mkdir(project);
  const options = {
    adapters: DEFAULT_AGENT_ADAPTERS,
    catalog: AGENT_CATALOG,
    runner: {
      async exec(binary: string, args: readonly string[]) {
        const version = binary === "claude" ? claudeVersions[0] : binary === "agy" ? agyVersions[0] : undefined;
        if (!version) return { exitCode: 127, stdout: "", stderr: "", notFound: true };
        return { exitCode: 0, stdout: args[0] === "--version" ? version : '{"loggedIn":true}', stderr: "" };
      },
    },
  };
  const node = await f.startNode({
    ...options,
    wrapTerminalHost: () => hc.host,
    configure: async (runtime) => {
      await runtime.repos.register(project, "added", ids.plainWorkspace);
    },
  });
  await f.waitForLinks(node);
  const owner = await f.openOwner();
  const created = readResult(
    await owner.call(opMethod("session/create"), { request_id: "reattach", agent, device: ids.personalDevice, place: { workspace: ids.plainWorkspace } }),
    OPS["session/create"].result,
  );
  const session = created.session.id;
  await hc.waitForStart(session);
  if (agent === modelAgent) {
    const hook = { hook_event_name: "SessionStart", session_id: "33cd3d4b-2d9c-4acb-bda4-c2bb199bd119", cwd: project };
    expect((await node.bridge.onSessionHook(session, utf8Encode(JSON.stringify(hook)))).status).toBe(200);
  }
  await node.bridge.idle();
  f.clock.advance(AGENT_STARTUP_TIMEOUT_MS);
  await node.bridge.tick();
  await node.bridge.idle();
  expect(node.bridge.engine.session(session)?.state.startup_blocked).toBe(true);
  await node.stop({ detachTerminals: true });
  await f.wire.settled();
  hc.output(session, `\x1b[2J\x1b[H${lines.join("\r\n")}`);
  const restarted = await f.startNode({ ...options, wrapTerminalHost: () => hc.reconnect() });
  await f.waitForLinks(restarted);
  expect(restarted.reattachedTerminals).toContainEqual(expect.objectContaining({ session, alive: true }));
  async function snapshot() {
    await restarted.terminals.settled(session);
    await restarted.bridge.idle();
    await f.wire.settled();
    const client = await f.openOwner();
    const sub = readResult(await client.call("session/subscribe", { session }), METHODS["session/subscribe"].result);
    if (sub.mode !== "snapshot") throw new Error("expected a snapshot");
    return sub.snapshot;
  }
  return { session, snapshot, hc, owner };
}

test("the first reattached screen restores a Claude approval missed while the node was down", async () => {
  await using resources = new AsyncDisposableStack();
  // Excerpt of the recorded Bash permission prompt.
  const { snapshot, session, hc, owner } = await reattach(resources, modelAgent, [
    " Bash command",
    " Create empty file allowed.txt",
    " touch allowed.txt",
    " Do you want to proceed?",
    " ❯ 1. Yes",
    "   2. Yes, and always allow access to /path/to/repo from this",
    "      project",
    "   3. Yes, and switch to auto mode · auto mode handles these prompts for you",
    "   4. No",
    "",
    " Esc to cancel · Tab to amend",
  ]);
  const state = await snapshot();
  expect(state.interactions).toMatchObject([{ kind: "permission", state: "pending", answerable: expect.arrayContaining(["client"]) }]);
  expect(state.session.state.activity).toBe("waiting");
  expect(state.session.state.startup_blocked).toBeUndefined();
  const card = state.interactions[0]!;
  const answer = owner.call("interaction/respond", { session, interaction: card.id, occurrence: card.occurrence, option: "yes", idempotency_key: "allow" });
  await hc.waitForInput(session, "1");
  hc.output(session, "\x1b[2J\x1b[H");
  readResult(await answer, METHODS["interaction/respond"].result);
  expect((await snapshot()).interactions[0]?.state).toBe("resolved");
});

test("the first reattached screen explains agy's sign-in blocker", async () => {
  await using resources = new AsyncDisposableStack();
  const { snapshot, hc, session } = await reattach(resources, "agy", ["Sign in required"]);
  const state = await snapshot();
  expect(state.interactions).toMatchObject([{ kind: "auth", state: "pending", title: "Sign in required", answerable: ["terminal"] }]);
  expect(state.session.state.activity).toBe("waiting");
  expect(state.session.state.startup_blocked).toBeUndefined();
  hc.output(session, "\x1b[2J\x1b[H");
  expect((await snapshot()).interactions[0]?.state).toBe("resolved");
});
