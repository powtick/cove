// The mock file system is shared across devices. A move keeps those files and changes the device,
// workspace and opaque file target. A delayed home becomes available through the topic-home-ready scenario.
import type { TopicHome, TopicRepo, TopicRepoInput } from "@cove/backend/ops";
import { initialFiles } from "../../../backend/src/node/topics/template.js";
import { MockError } from "./protocol.js";
import { broadcastTopic, type HubListeners, type MockState, type MockTopic, type MockWorkspace, nextId, nowIso, requireOnlineNode, sessionOf } from "./state.js";

export function repositories(state: MockState, input: TopicRepoInput[], previous: TopicRepo[] = []): TopicRepo[] {
  return input.map(({ device, workspace, note }) => {
    const ws = state.workspaces.get(workspace);
    const prior = previous.find((r) => r.device === device && r.workspace === workspace);
    if (!ws && prior) return { ...prior, removed: true, note };
    if (!ws || ws.home_topic || ws.device !== device) throw new MockError("not_found", "workspace not found");
    return { device, workspace, note, device_name: state.devices.get(device)?.name ?? device, name: ws.repo?.name ?? ws.name, path: ws.path, removed: false };
  });
}

export function prepareHome(state: MockState, topic: string, device: string, required: boolean): TopicHome | undefined {
  if (state.scenarios.has("topic-legacy")) {
    if (required) throw new MockError("invalid_params", "place required");
    return;
  }
  const node = state.devices.get(device);
  const pending = { device, device_name: node?.name ?? device, ready: false };
  if (!required && (!node?.node?.online || state.scenarios.has("topic-home-later") || state.scenarios.has("topic-node-old"))) return pending;
  requireOnlineNode(state, device);
  if (state.scenarios.has("topic-node-old")) throw new MockError("capability_missing", "update the node", { device });
  const path = `/home/dev/.cove/topics/${topic}`;
  const workspace = [...state.workspaces.values()].find((ws) => ws.device === device && ws.home_topic === topic)?.id ?? nextId(state, "0190a8f7");
  return { ...pending, ready: true, path, workspace, files: `topic-home:${topic}:${device}` };
}

export function installHome(state: MockState, { id: topic, name: title }: Pick<MockTopic, "id" | "name">, home: TopicHome | undefined, listeners?: HubListeners) {
  if (!home?.ready || !home.workspace || !home.path) return;
  const { device, path, workspace } = home;
  const mtime = nowIso(state);
  if (!state.fs.has(path)) {
    state.fs.set(path, { kind: "dir", path, mtime, branches: [{ name: "main" }] });
    for (const name of [".claude", "plans", "conclusions", "outputs"]) {
      const dir = path + "/" + name;
      state.fs.set(dir, { kind: "dir", path: dir, mtime });
    }
    for (const [name, content] of Object.entries(initialFiles(title))) {
      const file = path + "/" + name;
      state.fs.set(file, { kind: "file", path: file, content, mtime });
    }
  }
  if (state.workspaces.has(workspace)) return;
  const ws: MockWorkspace = {
    id: workspace,
    device,
    home_topic: topic,
    home_name: title,
    kind: "git",
    position: state.workspaces.size,
    name: topic,
    path,
    repo: { name: topic },
    worktrees: [{ id: nextId(state, "0190a8f5"), path, name: topic, main: true, branch: "main", live_sessions: 0 }],
  };
  state.workspaces.set(workspace, ws);
  if (listeners) publishHomes(state, listeners, [ws]);
  return ws;
}

export function publishHomes(state: MockState, listeners: HubListeners, upserts: MockWorkspace[]) {
  listeners.onTopicChange("worktrees", undefined, state.topicLog.append({ upserts }, "worktrees"));
}

export function setHomes(state: MockState, listeners?: HubListeners) {
  for (const topic of state.topics.values()) {
    if (state.scenarios.has("topic-legacy")) {
      delete topic.home;
      delete topic.repos;
    } else {
      const device = sessionOf(state, topic.main_session).device;
      topic.repos ??= [];
      if (!topic.home?.ready || state.scenarios.has("topic-home-later")) topic.home = prepareHome(state, topic.id, device, false);
      installHome(state, topic, topic.home, listeners);
    }
    if (listeners) broadcastTopic(state, listeners, topic);
  }
}

/** No running session is needed to browse or edit a ready home. */
export function fileTarget(state: MockState, id: string) {
  const home = [...state.topics.values()].find((t) => t.home?.ready && t.home.files === id)?.home;
  if (home) return { id, device: home.device, workspace: home.workspace, root: home.path, branch: "main" };
  const rec = sessionOf(state, id);
  return { id, device: rec.device, workspace: rec.session.workspace?.id, root: undefined, branch: rec.worktree?.branch };
}

export function copyHome(state: MockState, topic: MockTopic, device: string, progress: (bytes: number, total: number) => void) {
  if (!topic.home?.ready || topic.home.device === device) return;
  requireOnlineNode(state, topic.home.device);
  const total = [...state.fs.values()].filter((e) => e.path.startsWith(topic.home?.path + "/")).reduce((n, e) => n + Buffer.byteLength(e.content ?? ""), 0);
  progress(Math.floor(total / 2), total);
  if (state.scenarios.has("topic-copy-failed")) throw new MockError("topic_home_failed", "copy failed", { device, reason: "No space left on device" });
  progress(total, total);
}
