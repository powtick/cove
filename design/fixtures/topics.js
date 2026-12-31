// @ts-check
/**
 * Topics (design/topics.md): a main session and the sessions it sent out, as the list, the dispatch tree and the
 * relation graph read them. Pure: the hub says which session is in which topic, the rest is worked out here, the same
 * on both clients (design/usecases/topics.json).
 */
import { hasChat, leadOf, nodeOf } from "./attention.js";

/** @typedef {import("./attention.js").Session} Session */
/** @typedef {import("./attention.js").Snapshot} Snapshot */
/** @typedef {import("./attention.js").SessionNode} SessionNode */

/** Device and file target ids are scoped to their domain, like the session ids in the snapshot.
 * @typedef {{ device: string, device_name: string, ready: boolean, path?: string | undefined, files?: string | undefined, workspace?: string | undefined }} TopicHome
 */
/** @typedef {{ device: string, workspace: string, device_name: string, name: string, path: string, removed: boolean, note?: string | undefined }} TopicRepo */

/**
 * `main`: the session the user talks to, open or closed. `open` and `closed`: how many sessions it has, as its hub
 * counts them; the closed ones are read only once the topic is opened.
 * @typedef {{ id: string, domain: string, name: string, main: string, created_at: string, home?: TopicHome, repos?: TopicRepo[], open: number, closed: number, version: number }} Topic
 */

/**
 * A row of the dispatch tree. `open`: not closed; a closed one is in the tree only while something under it is open, or
 * as the main one.
 * @typedef {{ node: SessionNode, open: boolean, main: boolean, kids: TopicNode[] }} TopicNode
 */

/** @param {Snapshot} snap @param {string | null} domain */
export const topicReposOn = (snap, domain) => snap.domains.some((d) => d.id === domain && d.topicRepos);

/** @param {Snapshot} snap @param {string} id */
export const topicOf = (snap, id) => snap.topics?.find((topic) => topic.id === id);

/** The topic a session is in, open or closed. @param {Snapshot} snap @param {string} session */
export function topicOfSession(snap, session) {
  const at = snap.sessions.find((s) => s.id === session) ?? snap.archived.find((s) => s.id === session);
  return at?.topic === undefined ? undefined : topicOf(snap, at.topic);
}

/** @param {Session} a @param {Session} b */
const byAge = (a, b) => a.opened_at.localeCompare(b.opened_at) || a.id.localeCompare(b.id);

/**
 * Who sent out whom: the main session first with everything under it, then what nobody in the topic sent out (forks,
 * former main sessions), all in the order they were opened, never by state. `closed`: the ones not in the tree, the
 * last closed first.
 * @param {Snapshot} snap
 * @param {Topic} topic
 * @returns {{ tree: TopicNode[], closed: Session[] }}
 */
export function dispatchTree(snap, topic) {
  const open = snap.sessions.filter((s) => s.topic === topic.id);
  const over = snap.archived.filter((s) => s.topic === topic.id);
  const live = new Set(open.map((s) => s.id));
  const inside = [...open, ...over].sort(byAge);
  const known = new Set(inside.map((s) => s.id));
  /** @type {Map<string | undefined, Session[]>} */
  const under = new Map();
  for (const s of inside) {
    const parent = s.id !== topic.main && s.by !== undefined && s.by !== s.id && known.has(s.by) ? s.by : undefined;
    under.set(parent, [...(under.get(parent) ?? []), s]);
  }
  const placed = new Set();
  /** @param {Session} s @returns {TopicNode[]} */
  const branch = (s) => {
    const kids = (under.get(s.id) ?? []).flatMap(branch);
    const main = s.id === topic.main;
    if (!live.has(s.id) && !main && kids.length === 0) return [];
    placed.add(s.id);
    return [{ node: live.has(s.id) ? nodeOf(snap, s) : { session: s, attention: "idle" }, open: live.has(s.id), main, kids }];
  };
  const outermost = under.get(undefined) ?? [];
  const tree = [...outermost.filter((s) => s.id === topic.main), ...outermost.filter((s) => s.id !== topic.main)].flatMap(branch);
  const closed = over.filter((s) => !placed.has(s.id)).sort((a, b) => (b.closed_at ?? "").localeCompare(a.closed_at ?? "") || byAge(b, a));
  return { tree, closed };
}

/**
 * The main session anchors the tree. Only a user title replaces its label, and only another session can be selected.
 * Each open row keeps its own place, even in its parent's checkout.
 * @param {TopicNode} row
 * @param {string | undefined} current
 */
export function dispatchRow({ node: { session, attention }, open, main }, current) {
  return {
    mainLabel: main && !(session.title_source === "user" && session.title),
    selected: !main && session.id === current,
    quiet: !open || (!main && attention === "idle"),
    showPlace: open,
  };
}

/**
 * What a topic's row shows: the most urgent of all its sessions, and how many wait for the user. Something new to read
 * counts only in the main session: every one it sent out ends with something new.
 * @param {Snapshot} snap
 * @param {Topic} topic
 * @returns {{ lead: SessionNode | null, waiting: number }}
 */
export function topicState(snap, topic) {
  const nodes = snap.sessions
    .filter((s) => s.topic === topic.id && hasChat(s.agent))
    .map((s) => nodeOf(snap, s))
    .map((n) => (n.attention === "done" && n.session.id !== topic.main ? { ...n, attention: /** @type {const} */ ("idle") } : n));
  return { lead: leadOf(nodes), waiting: nodes.filter((n) => n.attention === "needs_you").length };
}

/** Nothing in it is open any more. @param {Topic} topic */
export const isOver = (topic) => topic.open === 0;

/** The sessions of no topic: what a session list and its marks are about. @param {Snapshot} snap @returns {Snapshot} */
export function outsideTopics(snap) {
  const known = new Set(snap.topics?.map((topic) => topic.id));
  return known.size === 0 ? snap : { ...snap, sessions: snap.sessions.filter((s) => s.topic === undefined || !known.has(s.topic)) };
}

/**
 * Sessions the user could make a topic of, with how many each sent out: the ones that sent out most of late first.
 * @param {Snapshot} snap
 * @param {number} limit
 * @returns {{ session: Session, sent: number }[]}
 */
export function topicCandidates(snap, limit) {
  /** @type {Map<string, number>} */
  const sent = new Map();
  for (const s of [...snap.sessions, ...snap.archived]) if (s.by !== undefined) sent.set(s.by, (sent.get(s.by) ?? 0) + 1);
  return outsideTopics(snap)
    .sessions.filter((s) => hasChat(s.agent) && sent.has(s.id))
    .map((session) => ({ session, sent: sent.get(session.id) ?? 0 }))
    .sort((a, b) => b.session.since.localeCompare(a.session.since) || a.session.id.localeCompare(b.session.id))
    .slice(0, limit);
}

/**
 * What a topic of session `main` takes along: `main`, all it sent out and took over from, and so on down, but nothing
 * that is in another topic.
 * @param {Snapshot} snap
 * @param {string} main
 * @returns {Set<string>}
 */
export function takenAlong(snap, main) {
  const free = [...snap.sessions, ...snap.archived].filter((s) => s.topic === undefined);
  const inside = new Set([main]);
  for (let size = 0; size !== inside.size; ) {
    size = inside.size;
    for (const s of free) if ((s.by !== undefined && inside.has(s.by)) || (s.replaced_by !== undefined && inside.has(s.replaced_by))) inside.add(s.id);
  }
  return inside;
}

/** Each topic with how many of its sessions are open and closed, as a hub counts them. @param {Snapshot} snap @returns {Snapshot} */
export function countedTopics(snap) {
  /** @param {readonly Session[]} sessions @param {string} id */
  const of = (sessions, id) => sessions.filter((s) => s.topic === id).length;
  return { ...snap, topics: (snap.topics ?? []).map((topic) => ({ ...topic, open: of(snap.sessions, topic.id), closed: of(snap.archived, topic.id) })) };
}

/**
 * The sample topics (topics.json): topics over another sample's sessions, and sessions of their own. `inside`: the
 * topic each session is in and which one sent it out.
 * @typedef {{ topics: Omit<Topic, "open" | "closed">[], inside: Record<string, { topic?: string, by?: string }>, sessions: Session[], archived: Session[] }} SampleTopics
 */

/** Lays the sample topics over a sample snapshot. @param {Snapshot} snap @param {SampleTopics} sample @returns {Snapshot} */
export function withSampleTopics(snap, sample) {
  /** @param {Session} s @returns {Session} */
  const placed = (s) => ({ ...s, ...sample.inside[s.id] });
  return countedTopics({
    ...snap,
    topics: sample.topics.map((topic) => ({ ...topic, open: 0, closed: 0 })),
    sessions: [...snap.sessions, ...sample.sessions].map(placed),
    archived: [...snap.archived, ...sample.archived].map(placed),
  });
}
