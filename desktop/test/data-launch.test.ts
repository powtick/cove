import { expect, test } from "bun:test";
import type { JsonObject } from "@agent-bridge/protocol";
import { encodeRpc } from "@agent-bridge/wire";
import { MOCK_DEFAULTS } from "@cove/mock-hub";
import { memoryBackend } from "../src/renderer/src/data/cache";
import { createSessionOp } from "../src/renderer/src/data/create-ops";
import { SessionFeed } from "../src/renderer/src/data/feed";
import { startHubData } from "../src/renderer/src/data/hub";
import { resumeArchivedSession } from "../src/renderer/src/data/lists-ops";
import { closeSession } from "../src/renderer/src/data/session-actions";
import { timelineOf } from "../src/renderer/src/data/timeline";
import { scoped } from "../src/renderer/src/data/view";
import { makeT, STRINGS, workingText } from "../src/renderer/src/shared";
import { domainInfo, HUB_ID, MockBridge, MockWire, StepClock } from "./data-wire";

const idle = "0190a8f0-0000-7000-8000-000000000204";
const zh = makeT(STRINGS.zh);
const en = makeT(STRINGS.en);

async function setup() {
  const clock = new StepClock();
  const wire = new MockWire();
  const runtime = startHubData({ bridge: new MockBridge(wire, domainInfo()), clock, version: "0.1.0", cache: () => memoryBackend() });
  const feed = new SessionFeed(runtime);
  runtime.onEngine((hub, output) => feed.onEngine(hub, output));
  await runtime.refresh();
  await wire.settle();
  const link = runtime.link(HUB_ID);
  if (!link) throw new Error("no link");
  const notify = (method: string, params: JsonObject) => link.onFrame(wire.link, encodeRpc({ kind: "notification", method, params }));
  const report = (requestId: string, stage: string, extra: JsonObject = {}) => notify("_cove/session/launch_progress", { request_id: requestId, stage, ...extra });
  const status = (params: JsonObject) => notify("session/status", { session: idle, ...params });
  const steps = link.launches.store.getState;
  const view = () => {
    const { snapshot, status } = feed.store.getState();
    if (!snapshot) throw new Error("no snapshot");
    return timelineOf(snapshot, { hubId: HUB_ID, deviceName: () => "", launch: steps().sessions.get(idle) }, status).transcript.working;
  };
  const create = (requestId: string) => {
    const device = MOCK_DEFAULTS.deviceMbpId;
    const worktree = Object.values(runtime.store.getState().domains[HUB_ID]?.data.workspaces ?? {}).find((w) => w.device === device && w.kind === "git")?.worktrees[0];
    if (!worktree) throw new Error("missing workspace");
    return createSessionOp(runtime, { hubId: HUB_ID, device, agent: "claude-code", place: { worktree: worktree.id }, requestId });
  };
  return { wire, clock, steps, view, feed, runtime, report, status, create };
}

test("only confirmed stages of this connection's create are shown, once per step, until the response", async () => {
  const h = await setup();
  const creating = h.create("make");
  const step = () => h.steps().requests.get("make");
  h.report("another", "creating_session");
  h.report("make", "creating_worktree");
  h.report("make", "resuming_session");
  expect(step()).toBeUndefined();
  h.report("make", "creating_session");
  expect(workingText(zh, step()!)).toBe("正在创建会话");
  const first = step();
  h.clock.advance(1000);
  h.report("make", "creating_session");
  expect(step()).toBe(first);
  h.report("make", "creating_worktree", { worktree_name: "auto-harbor" });
  expect(workingText(zh, step()!)).toBe("正在创建 worktree auto-harbor");
  expect(workingText(en, step()!)).toBe("Creating worktree auto-harbor");
  expect(step()?.since).toBe(new Date(h.clock.now()).toISOString());
  h.clock.advance(1000);
  h.report("make", "starting_agent", { agent: "claude-code" });
  expect(workingText(zh, step()!)).toBe("正在启动 Claude Code");
  const launch = step();
  await h.wire.settle();
  const result = await creating;
  if (!result.ok) throw new Error("create failed");
  h.report("make", "creating_session");
  expect(step()).toBeUndefined();
  expect(h.steps().sessions.get(result.result.session.id)?.step).toBe(launch);
});

test("resume retains its clock through awaiting_prompt until the explicit clear, including an unrelated status patch", async () => {
  const h = await setup();
  const key = scoped(HUB_ID, idle);
  const closing = closeSession(h.runtime, key, { idempotencyKey: "close" });
  await h.wire.settle();
  await closing;
  h.feed.open(HUB_ID, idle);
  await h.wire.settle();
  const resumed = resumeArchivedSession(h.runtime, key, { requestId: "restore" });
  expect(h.view()).toBeUndefined();
  h.report("restore", "resuming_session");
  const work = h.view();
  expect(workingText(zh, work!)).toBe("正在恢复会话");
  h.clock.advance(1000);
  await h.wire.settle();
  await resumed;
  h.feed.resubscribe();
  await h.wire.settle();
  expect(h.view()).toBeUndefined();
  h.status({ awaiting_prompt: true });
  expect(h.view()).toEqual(work);
  h.status({ terminal_title: "Sample" });
  expect(h.view()).toEqual(work);
  h.status({ awaiting_prompt: null });
  expect(h.view()).toBeUndefined();
  expect(h.steps().sessions.has(idle)).toBe(false);
});

test("a lost connection clears unconfirmed launches and a new link ignores late notifications", async () => {
  const h = await setup();
  const creating = h.create("lost");
  h.report("lost", "creating_session");
  expect(h.steps().requests.size).toBe(1);
  h.wire.drop();
  expect(h.steps().requests.size).toBe(0);
  expect((await creating).ok).toBe(false);
  h.wire.connect();
  await h.wire.settle();
  h.report("lost", "starting_agent", { agent: "agy" });
  expect(h.steps().requests.size).toBe(0);
});
