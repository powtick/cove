// Topics of the browser preview: what a hub does with them, done to the sample's snapshot.
import { replayRepos } from "../data/topic-ops";
import { connectionOf, countedTopics, FILES, type Session, type Snapshot, type Topic, type TopicHome, type TopicRepo, takenAlong, topicReposOn } from "../shared";
import { useStore } from "../store";

const all = (snap: Snapshot): Session[] => [...snap.sessions, ...snap.archived];
const edit = (snap: Snapshot, change: (s: Session) => Session): Snapshot => countedTopics({ ...snap, sessions: snap.sessions.map(change), archived: snap.archived.map(change) });

/** A time later than every topic's, so a new one is listed first. */
export const nextTopicTime = (snap: Snapshot): string => new Date(Math.max(Date.parse(snap.now), ...(snap.topics ?? []).map((topic) => Date.parse(topic.created_at) + 1))).toISOString();

/** Makes a topic of session `main`; returns its id. */
export function makeSampleTopic(main: string, name: string, repos?: TopicRepo[], inHome = false): string {
  const { snap } = useStore.getState();
  const machine = all(snap).find((s) => s.id === main)?.machine ?? "";
  const domain = snap.machines.find((m) => m.id === machine)?.domain ?? "";
  const id = `t-${main}`;
  const topic: Topic = { id, domain, name, main, created_at: nextTopicTime(snap), ...(repos && { repos, home: makeHome(snap, id, machine) }), open: 0, closed: 0, version: 1 };
  const inside = takenAlong(snap, main);
  useStore.setState({ snap: edit({ ...snap, topics: [...(snap.topics ?? []), topic] }, (s) => (inside.has(s.id) ? { ...s, topic: id, ...(inHome && s.id === main && homePlace(topic)) } : s)) });
  return id;
}

function makeHome(snap: Snapshot, id: string, device: string): TopicHome {
  const deviceName = snap.machines.find((m) => m.id === device)?.name ?? device;
  const ready = connectionOf(snap, device) === "online";
  const root = FILES.home[device] ?? FILES.default_home;
  const path = root.includes("\\") ? root + "\\.cove\\topics\\" + id : root + "/.cove/topics/" + id;
  return { device, device_name: deviceName, ready, ...(ready && { path, workspace: "home-" + id, files: "files-" + device + "-" + id }) };
}

function homePlace(topic: Topic) {
  return { home_topic: topic.id, ...(topic.home?.path && { home_path: topic.home.path }), repo: topic.name, branch: "", project: topic.home?.workspace ?? topic.id };
}

export function saveSampleRepos(base: Topic, draft: TopicRepo[]) {
  useStore.setState(({ snap }) => ({
    snap: {
      ...snap,
      topics: (snap.topics ?? []).map((topic) => {
        if (topic.id !== base.id) return topic;
        const repos = topic.version === base.version ? draft : replayRepos(base.repos ?? [], draft, topic.repos ?? []);
        const saved = repos.map(({ note, ...row }) => ({ ...row, ...(note?.trim() && { note: note.trim() }) }));
        return { ...topic, repos: saved, version: topic.version + 1 };
      }),
    },
  }));
}

export function renameSampleTopic(id: string, name: string): void {
  useStore.setState(({ snap }) => ({
    snap: edit({ ...snap, topics: (snap.topics ?? []).map((t) => (t.id === id ? { ...t, name, version: t.version + 1 } : t)) }, (s) => (s.home_topic === id ? { ...s, repo: name } : s)),
  }));
}

/** Puts session `main` in the place of the topic's main one, which is closed, and opens the topic on it. */
export function replaceSampleMain(id: string, main: string): void {
  const { snap } = useStore.getState();
  const topic = snap.topics?.find((t) => t.id === id);
  if (!topic) return;
  const former = topic.main;
  const device = snap.sessions.find((s) => s.id === main)?.machine ?? "";
  const { home: _home, repos, ...rest } = topic;
  const next = { ...rest, main, version: topic.version + 1, ...(topicReposOn(snap, topic.domain) && { home: makeHome(snap, id, device), repos: repos ?? [] }) };
  useStore.setState((s) => ({
    snap: edit({ ...s.snap, topics: (s.snap.topics ?? []).map((topic) => (topic.id === id ? next : topic)) }, (session) =>
      session.id === main ? { ...session, topic: id, ...(next.home && homePlace(next)) } : session.id === former || session.replaced_by === former ? { ...session, replaced_by: main } : session,
    ),
  }));
  if (former) useStore.getState().close(former);
  useStore.setState((s) => ({ snap: countedTopics(s.snap) }));
  useStore.getState().openTopic(id, main);
}

export function dissolveSampleTopic(id: string, closeSessions: boolean): void {
  const open = useStore.getState().snap.sessions.filter((s) => s.topic === id);
  const without = ({ topic: _gone, ...s }: Session): Session => s;
  useStore.setState((s) => ({ snap: edit({ ...s.snap, topics: (s.snap.topics ?? []).filter((topic) => topic.id !== id) }, (session) => (session.topic === id ? without(session) : session)) }));
  if (closeSessions) for (const session of open) useStore.getState().close(session.id);
}

/** Makes a session without turning the sessions page to it: it shows on its topic. */
export function besidesDetail(make: () => string): string {
  const { detail, cursor } = useStore.getState();
  const id = make();
  useStore.setState({ detail, cursor });
  return id;
}
