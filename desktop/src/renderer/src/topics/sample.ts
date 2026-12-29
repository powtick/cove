// Topics of the browser preview: what a hub does with them, done to the sample's snapshot.
import { countedTopics, type Session, type Snapshot, type Topic, takenAlong } from "../shared";
import { useStore } from "../store";

const all = (snap: Snapshot): Session[] => [...snap.sessions, ...snap.archived];
const edit = (snap: Snapshot, change: (s: Session) => Session): Snapshot => countedTopics({ ...snap, sessions: snap.sessions.map(change), archived: snap.archived.map(change) });

/** Makes a topic of session `main`; returns its id. */
export function makeSampleTopic(main: string, name: string): string {
  const { snap } = useStore.getState();
  const domain = snap.machines.find((m) => m.id === all(snap).find((s) => s.id === main)?.machine)?.domain ?? "";
  const id = `t-${main}`;
  const topic: Topic = { id, domain, name, main, open: 0, closed: 0, version: 1 };
  const inside = takenAlong(snap, main);
  useStore.setState({ snap: edit({ ...snap, topics: [...(snap.topics ?? []), topic] }, (s) => (inside.has(s.id) ? { ...s, topic: id } : s)) });
  return id;
}

export function renameSampleTopic(id: string, name: string): void {
  useStore.setState((s) => ({ snap: { ...s.snap, topics: (s.snap.topics ?? []).map((topic) => (topic.id === id ? { ...topic, name, version: topic.version + 1 } : topic)) } }));
}

/** Puts session `main` in the place of the topic's main one, which is closed, and opens the topic on it. */
export function replaceSampleMain(id: string, main: string): void {
  const former = useStore.getState().snap.topics?.find((topic) => topic.id === id)?.main;
  useStore.setState((s) => ({
    snap: edit({ ...s.snap, topics: (s.snap.topics ?? []).map((topic) => (topic.id === id ? { ...topic, main, version: topic.version + 1 } : topic)) }, (session) =>
      session.id === main ? { ...session, topic: id } : session.id === former || session.replaced_by === former ? { ...session, replaced_by: main } : session,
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
