// A topic's home has its own file target, independent of the conversation it is displayed beside.
// Drafts, watches and open files stay keyed by the opaque target even when the main session changes.
import { panesOf } from "../panes";
import { connectionOf, type Disk, type Session, type Snapshot, sessionRoot, topicOf, topicReposOn } from "../shared";
import { type Store, useStore } from "../store";
import { panelOf, useFiles } from "./panels";

export type FileTarget = Pick<Session, "id" | "machine"> & { titleOfRoot?: string };

function homeOf(snap: Snapshot, id: string) {
  return snap.topics?.find((t) => t.home?.ready && t.home.files === id && topicReposOn(snap, t.domain));
}

export function fileTarget(snap: Snapshot, id: string): FileTarget | undefined {
  const topic = homeOf(snap, id);
  if (topic?.home) return { id, machine: topic.home.device, titleOfRoot: topic.name };
  const session = snap.sessions.find((s) => s.id === id);
  return session?.home_topic ? { id, machine: session.machine, titleOfRoot: session.repo } : session;
}

export function homeKey(s: Store, id: string) {
  if (s.module !== "topics" || s.topicPage.kind !== "topic") return;
  const topic = topicOf(s.snap, s.topicPage.id);
  return topic?.main === id && topic.home?.ready && topicReposOn(s.snap, topic.domain) ? topic.home.files : undefined;
}

export function panelKey(s: Store, id: string) {
  const key = homeKey(s, id);
  return key && panelOf(key)?.open ? key : id;
}

export function useFilePanel(id: string, live: boolean) {
  const home = useStore((s) => homeKey(s, id));
  return useFiles((s) => {
    if (home && s.panels[home]?.open) return s.panels[home];
    return live && s.panels[id]?.open ? s.panels[id] : undefined;
  });
}

export function useFileTarget(session: Session) {
  const home = useStore((s) => homeKey(s, session.id));
  const key = useFiles((s) => (home && s.panels[home]?.open ? home : session.id));
  const snap = useStore((s) => s.snap);
  const target = fileTarget(snap, key) ?? session;
  return { target, offline: connectionOf(snap, target.machine) !== "online" };
}

export function visibleTargets(state: Store) {
  return panesOf(state).flatMap(({ id }) => {
    const home = homeKey(state, id);
    return home ? [id, home] : [id];
  });
}

export function panelOwner(state: Store, id: string) {
  const owner = homeOf(state.snap, id)?.main ?? id;
  return { owner, other: owner === id ? homeKey(state, id) : owner };
}

export function sampleRoot(snap: Snapshot, disk: Disk, id: string) {
  const session = snap.sessions.find((x) => x.id === id);
  return session ? sessionRoot(disk, snap, session) : homeOf(snap, id)?.home?.path;
}
