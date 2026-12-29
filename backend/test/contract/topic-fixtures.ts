import type { JsonObject } from "@agent-bridge/protocol";

import { type CoveWorkspace, opMethod, type Resources, type Topic } from "../../src/ops/index.js";
import type { NodeToHub } from "../../src/ops/node-control.js";
import { type Block, deviceName, domainName, ids, later, now, path, version } from "./fixtures.js";

export type TopicAction = { readonly method: string; readonly params: JsonObject } | { readonly device: string; readonly message: NodeToHub };
export interface TopicStep {
  readonly action: TopicAction;
  readonly change: JsonObject;
}

export interface TopicFixture {
  readonly block: Block;
  readonly key?: string;
  /** Parameters of the list the topic starts from. */
  readonly list?: JsonObject;
  readonly initial: JsonObject;
  readonly steps: readonly [TopicStep, TopicStep];
  /** Client entrypoints for targets that cannot inject the node-side event used by the main case. */
  readonly clientSteps?: readonly [TopicStep, TopicStep];
  /** Whole snapshot after a reconnect when this topic doesn't replay. */
  readonly latest?: JsonObject;
}

function step(op: string, params: JsonObject, change: JsonObject): TopicStep {
  return { action: { method: opMethod(op), params }, change };
}

function resource(used: number, sampledAt: string): Resources {
  return { cpu: { per_core: [10], load: [1, 1, 1] }, memory: { used_bytes: used, total_bytes: 10 }, disk: { used_bytes: 1, total_bytes: 10, free_bytes: 9 }, uptime_s: 1, sampled_at: sampledAt };
}

export const firstResources = resource(1, now);
const middleResources = resource(3, later);
const latestResources = resource(4, later);
export const linuxResources = resource(2, now);

function samples(sample: Resources): TopicStep {
  return { action: { device: ids.personalDevice, message: { type: "resources", sample } }, change: { value: { [ids.personalDevice]: sample } } };
}

export const workspace: CoveWorkspace = {
  id: ids.workspace,
  device: ids.personalDevice,
  kind: "git",
  name: "Fixture repository",
  path: path.repo,
  repo: { name: "fixture/project" },
  worktrees_dir: `${path.home}/.cove/worktrees/repo`,
  worktrees: [{ id: ids.mainWorktree, name: "repo", path: path.repo, branch: "main", main: true, live_sessions: 1 }],
};

function workspaceRename(name: string): TopicStep {
  return {
    action: { device: ids.personalDevice, message: { type: "worktrees", workspaces: [{ ...workspace, name }] } },
    change: { upserts: [{ id: ids.workspace, name }] },
  };
}

function createWorktree(branch: string, requestId: string): TopicStep {
  return step("worktree/create", { request_id: requestId, workspace: ids.workspace, branch: { new: branch } }, { upserts: [{ id: ids.workspace, worktrees: [{ branch, main: false }] }] });
}

export const topicFixtures: Readonly<Record<Topic, TopicFixture>> = {
  sessions: {
    block: "B1",
    initial: { items: [{ summary: { id: ids.session }, created_by: { kind: "device", device: ids.personalDevice } }] },
    steps: [
      step("session/mark_seen", { session: ids.session, seen_at: now }, { upserts: [{ summary: { id: ids.session }, seen_at: now }] }),
      step("session/mark_seen", { session: ids.session, seen_at: later }, { upserts: [{ summary: { id: ids.session }, seen_at: later }] }),
    ],
  },
  devices: {
    block: "B5",
    initial: { items: [{ id: ids.personalDevice, name: deviceName }] },
    steps: [
      step("device/rename", { device: ids.personalDevice, name: "First device rename", version }, { upserts: [{ id: ids.personalDevice, name: "First device rename" }] }),
      step("device/rename", { device: ids.personalDevice, name: "Second device rename", version: version + 1 }, { upserts: [{ id: ids.personalDevice, name: "Second device rename" }] }),
    ],
  },
  device_resources: {
    block: "B5",
    initial: { value: { [ids.personalDevice]: firstResources, [ids.linuxDevice]: linuxResources } },
    steps: [samples(middleResources), samples(latestResources)],
    latest: { value: { [ids.personalDevice]: latestResources, [ids.linuxDevice]: linuxResources } },
  },
  domain: {
    block: "B5",
    initial: { domain: { hub_id: ids.hub, name: domainName } },
    steps: [
      step("domain/rename", { name: "First rename" }, { value: { hub_id: ids.hub, name: "First rename" } }),
      step("domain/rename", { name: "Second rename" }, { value: { hub_id: ids.hub, name: "Second rename" } }),
    ],
  },
  worktrees: {
    block: "B4",
    initial: { items: [{ id: ids.workspace, name: workspace.name }] },
    steps: [workspaceRename("First workspace rename"), workspaceRename("Second workspace rename")],
    clientSteps: [createWorktree("fixture/first", ids.request), createWorktree("fixture/second", ids.secondRequest)],
  },
  services: {
    block: "B6",
    initial: { items: [{ id: ids.service }] },
    steps: [
      step("provider/update", { provider: ids.service, name: "First service rename", version }, { upserts: [{ id: ids.service, name: "First service rename" }] }),
      step("provider/remove", { provider: ids.service }, { removes: [ids.service] }),
    ],
  },
  tasks: {
    block: "B8",
    initial: { items: [{ id: ids.task, created_by: { kind: "device", device: ids.personalDevice } }] },
    steps: [
      step("task/update", { task: ids.task, changes: { name: "First task rename" }, version }, { upserts: [{ id: ids.task, name: "First task rename" }] }),
      step("task/pause", { task: ids.task }, { upserts: [{ id: ids.task, paused: true }] }),
    ],
  },
  task_runs: {
    block: "B8",
    key: ids.task,
    list: { task: ids.task },
    initial: { items: [{ id: ids.taskRun, task: ids.task }] },
    steps: [
      step("task/run", { task: ids.task, request_id: ids.request }, { upserts: [{ task: ids.task, trigger: "manual" }] }),
      step("task/run", { task: ids.task, request_id: ids.secondRequest }, { upserts: [{ task: ids.task, trigger: "manual" }] }),
    ],
  },
  session_topics: {
    block: "B4",
    initial: { items: [{ id: ids.topic, main_session: ids.secondSession }] },
    steps: [
      step("topic/rename", { topic: ids.topic, name: "First topic rename", version }, { upserts: [{ id: ids.topic, name: "First topic rename" }] }),
      step("topic/dissolve", { topic: ids.topic, close_sessions: false }, { removes: [ids.topic] }),
    ],
  },
  inbox: {
    block: "B4",
    initial: { items: [{ id: ids.inboxEntry, state: "open" }] },
    steps: [
      step("inbox/later", { entry: ids.inboxEntry, version }, { upserts: [{ id: ids.inboxEntry, state: "later" }] }),
      step("inbox/done", { entry: ids.inboxEntry, version: version + 1 }, { removes: [ids.inboxEntry] }),
    ],
  },
  plugins: {
    block: "B10",
    initial: { items: [{ id: ids.plugin, state: "running" }] },
    steps: [
      step("plugin/update", { plugin: ids.plugin, version, enabled: false }, { upserts: [{ id: ids.plugin, state: "disabled" }] }),
      step("plugin/remove", { plugin: ids.plugin }, { removes: [ids.plugin] }),
    ],
  },
  plugin_events: {
    block: "B10",
    key: ids.plugin,
    list: { plugin: ids.plugin },
    initial: { items: [{ id: ids.pluginEvent }] },
    steps: [
      step("plugin/send_test", { plugin: ids.plugin, type: "message" }, { upserts: [{ plugin: ids.plugin, test: true }] }),
      step("plugin/send_test", { plugin: ids.plugin, type: "message" }, { upserts: [{ plugin: ids.plugin, test: true }] }),
    ],
  },
};

export const topicNames = Object.keys(topicFixtures) as Topic[];
