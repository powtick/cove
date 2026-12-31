// Topics of the mock hub: a main session and what it sent out. Which sessions join by themselves is in `topicOf`
// (state.ts); here a topic is made, changed and read.
import { OPS, type OpName, type OpParams, type OpResult, sessionName, TERMINAL_AGENT, type TopicHome, type TopicMember, type TopicRepo } from "@cove/backend/ops";

import { MockError, paginate, toJson } from "./protocol.js";
import { broadcastSession, broadcastTopic, type HubListeners, type MockSessionRecord, type MockState, type MockTopic, nextId, nowIso, sessionOf, topicView } from "./state.js";

import { copyHome, installHome, prepareHome, publishHomes, repositories } from "./topic-homes.js";

interface TopicCall {
  readonly progress: (request: string, bytes: number, total: number) => void;
  readonly state: MockState;
  readonly listeners: HubListeners;
  /** The ordinary operations a topic is made of. */
  readonly openSession: (params: OpParams<"session/create">) => OpResult<"session/create">;
  readonly closeSession: (session: string) => void;
}

type TopicOp = Extract<OpName, `topic/${string}`>;
type Handlers = { readonly [Op in TopicOp]: (on: TopicCall, params: OpParams<Op>) => unknown };

/** Every `_cove/topic/*` operation; anything else is `undefined`. */
export function dispatchTopicOp(on: TopicCall, op: OpName, params: Record<string, unknown>): { readonly result: unknown } | undefined {
  return isTopicOp(op) ? { result: call(on, op, params) } : undefined;
}

function call<Op extends TopicOp>(on: TopicCall, op: Op, params: Record<string, unknown>): unknown {
  if (on.state.scenarios.has("topic-legacy") && (op === "topic/repos" || params.repos !== undefined)) throw new MockError("invalid_params", "repository lists unavailable");
  return handlers[op](on, OPS[op].params.parse(params) as OpParams<Op>);
}

function isTopicOp(op: OpName): op is TopicOp {
  return Object.hasOwn(handlers, op);
}

const handlers: Handlers = {
  "topic/list": ({ state }, p) => {
    const activity = new Map<string, string>();
    if (p.recent) for (const rec of state.sessions.values()) if (rec.topic && (activity.get(rec.topic) ?? "") < rec.session.last_activity_at) activity.set(rec.topic, rec.session.last_activity_at);
    const views = [...state.topics.values()].flatMap((topic) => {
      const lead = state.sessions.get(topic.main_session)?.session;
      if (p.agents_only && lead?.agent.id === TERMINAL_AGENT) return [];
      const repo = lead?.workspace?.repo?.name ?? lead?.workspace?.name;
      const query = p.query?.trim().toLowerCase();
      if (query && ![topic.name, repo].some((s) => s?.toLowerCase().includes(query))) return [];
      return [{ ...topicView(state, topic), ...((p.recent || p.query || p.agents_only) && repo && { repo }) }];
    });
    if (p.recent) views.sort((a, b) => (activity.get(b.id) ?? "").localeCompare(activity.get(a.id) ?? "") || b.id.localeCompare(a.id));
    return { ...paginate(views, p.after, p.limit), cursor: state.topicLog.cursor("session_topics") };
  },
  "topic/get": ({ state }, p) => {
    const topic = topicNamed(state, p.topic);
    return { topic: topicView(state, topic), sessions: members(state, topic) };
  },
  "topic/start": (on, { topic_name: name, repos, ...create }) => {
    const id = nextId(on.state, "0190a8f5");
    const list = repositories(on.state, repos ?? []);
    const home = prepareHome(on.state, id, create.device, !create.place);
    const opened = openAt(on, { id, name }, home, create);
    return { ...opened, topic: make(on, id, name, sessionOf(on.state, opened.session.id), home, list) };
  },
  "topic/create": (on, p) => {
    const rec = sessionOf(on.state, p.session);
    const taken = rec.topic === undefined ? undefined : on.state.topics.get(rec.topic);
    if (taken) throw new MockError("conflict", "the session is in a topic", { current: toJson(topicView(on.state, taken)) });
    const list = repositories(on.state, p.repos ?? []);
    const id = nextId(on.state, "0190a8f5");
    const home = prepareHome(on.state, id, rec.device, false);
    installHome(on.state, { id, name: p.name }, home, on.listeners);
    return { topic: make(on, id, p.name, rec, home, list) };
  },
  "topic/replace": (on, { topic: id, replaces, ...create }) => {
    const { state, listeners } = on;
    const topic = topicNamed(state, id);
    if (topic.main_session !== replaces) throw new MockError("conflict", "another session is the main one", { current: toJson(topicView(state, topic)) });
    const home = topic.home?.ready && topic.home.device === create.device ? topic.home : prepareHome(state, id, create.device, !create.place);
    if (!create.place && state.scenarios.has("topic-node-old")) throw new MockError("capability_missing", "update the node", { device: create.device });
    copyHome(state, topic, create.device, (bytes, total) => on.progress(create.request_id, bytes, total));
    const opened = openAt(on, topic, home, create);
    if (home) topic.home = home;
    const main = sessionOf(state, opened.session.id);
    main.topic = topic.id;
    edit(state, topic, { main_session: main.id });
    for (const rec of state.sessions.values()) if (rec.id === replaces || rec.replaced_by === replaces) rec.replaced_by = main.id;
    broadcastSession(state, listeners, main);
    on.closeSession(replaces);
    broadcastTopic(state, listeners, topic);
    return { ...opened, topic: topicView(state, topic) };
  },
  "topic/repos": ({ state, listeners }, p) => {
    const topic = topicNamed(state, p.topic);
    if (topic.version !== p.version) throw new MockError("conflict", "topic version mismatch", { current: toJson(topicView(state, topic)) });
    topic.repos = repositories(state, p.repos, topic.repos);
    edit(state, topic, {});
    broadcastTopic(state, listeners, topic);
    return { topic: topicView(state, topic) };
  },
  "topic/rename": ({ state, listeners }, p) => {
    const topic = topicNamed(state, p.topic);
    if (topic.version !== p.version) throw new MockError("conflict", "topic version mismatch", { current: toJson(topicView(state, topic)) });
    edit(state, topic, { name: p.name });
    const homes = [...state.workspaces.values()].filter((w) => w.home_topic === topic.id);
    for (const ws of homes) ws.home_name = topic.name;
    if (homes.length) publishHomes(state, listeners, homes);
    for (const rec of state.sessions.values()) {
      if (rec.home_topic !== topic.id) continue;
      rec.home_name = topic.name;
      broadcastSession(state, listeners, rec);
    }
    broadcastTopic(state, listeners, topic);
    return { topic: topicView(state, topic) };
  },
  "topic/dissolve": ({ state, listeners, closeSession }, p) => {
    const topic = topicNamed(state, p.topic);
    state.topics.delete(topic.id);
    listeners.onTopicChange("session_topics", undefined, state.topicLog.append({ removes: [topic.id] }, "session_topics"));
    for (const rec of [...state.sessions.values()].filter((rec) => rec.topic === topic.id)) {
      delete rec.topic;
      if (rec.archived_at) continue;
      if (p.close_sessions) closeSession(rec.id);
      else broadcastSession(state, listeners, rec);
    }
    return {};
  },
};

function openAt(on: TopicCall, topic: Pick<MockTopic, "id" | "name">, home: TopicHome | undefined, create: Omit<OpParams<"topic/start">, "topic_name">) {
  const params = OPS["session/create"].params.parse({ ...create, place: create.place ?? { workspace: home?.workspace } });
  // Resolve the place against a tentative workspace. Publish it only once the session exists.
  const root = home?.path;
  const fresh = root && !on.state.fs.has(root);
  const ws = installHome(on.state, topic, home);
  try {
    const opened = on.openSession(params);
    if (ws) publishHomes(on.state, on.listeners, [ws]);
    return opened;
  } catch (error) {
    if (ws) on.state.workspaces.delete(ws.id);
    if (fresh) for (const path of on.state.fs.keys()) if (path === root || path.startsWith(root + "/")) on.state.fs.delete(path);
    throw error;
  }
}

function topicNamed(state: MockState, ref: string): MockTopic {
  const topic = state.topics.get(ref);
  if (!topic) throw new MockError("not_found", "topic not found");
  return topic;
}

function edit(state: MockState, topic: MockTopic, changes: Partial<Pick<MockTopic, "name" | "main_session">>): void {
  Object.assign(topic, changes, { version: topic.version + 1, updated_at: nowIso(state) });
}

/** A topic of `main` and all it sent out or took over from, as far as those are in none. */
function make({ state, listeners }: TopicCall, id: string, name: string, main: MockSessionRecord, home: TopicHome | undefined, repos: TopicRepo[]) {
  const at = nowIso(state);
  const topic: MockTopic = { id, ...(home && { home, repos }), name, main_session: main.id, version: 1, created_at: at, updated_at: at };
  state.topics.set(topic.id, topic);
  gather(state, topic.id, main);
  for (const rec of state.sessions.values()) if (rec.topic === topic.id && !rec.archived_at) broadcastSession(state, listeners, rec);
  broadcastTopic(state, listeners, topic);
  return topicView(state, topic);
}

export function gather(state: MockState, topic: string, from: MockSessionRecord): void {
  from.topic = topic;
  for (const rec of state.sessions.values()) {
    const under = (rec.created_by.kind === "agent" && rec.created_by.session === from.id) || rec.replaced_by === from.id;
    if (under && rec.topic === undefined && rec.purpose === undefined) gather(state, topic, rec);
  }
}

function statusOf(rec: MockSessionRecord): TopicMember["status"] {
  const { state } = rec.session;
  if (rec.archived_at) return "closed";
  if (state.activity === "waiting") return "waiting";
  if (state.error) return "failed";
  return state.activity === "working" ? "working" : "idle";
}

/** The main session first, each followed by what it sent out. */
function members(state: MockState, topic: MockTopic): TopicMember[] {
  const inside = [...state.sessions.values()].filter((rec) => rec.topic === topic.id).sort((a, b) => a.opened_at.localeCompare(b.opened_at));
  const parentOf = ({ id, created_by: by }: MockSessionRecord) => (id !== topic.main_session && by.kind === "agent" ? inside.find((rec) => rec.id === by.session && rec.id !== id)?.id : undefined);
  const under = (parent: string | undefined): TopicMember[] =>
    inside
      .filter((rec) => parentOf(rec) === parent)
      .sort((a, b) => Number(b.id === topic.main_session) - Number(a.id === topic.main_session))
      .flatMap((rec) => [member(state, topic, rec, parent), ...under(rec.id)]);
  return under(undefined);
}

function member(state: MockState, topic: MockTopic, rec: MockSessionRecord, parent: string | undefined): TopicMember {
  const { workspace, title, agent, ext } = rec.session;
  const name = sessionName(ext);
  const repo = workspace?.repo?.name ?? workspace?.name;
  return {
    id: rec.id,
    ...(name !== undefined && { name }),
    ...(title !== undefined && { title }),
    main: rec.id === topic.main_session,
    ...(parent !== undefined && { parent }),
    status: statusOf(rec),
    agent: agent.id,
    device: state.devices.get(rec.device)?.name ?? rec.device,
    ...(repo !== undefined && { repo }),
    ...(workspace?.branch !== undefined && { branch: workspace.branch }),
  };
}
