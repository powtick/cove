// @ts-check
/**
 * The inbox (design/inbox.md): which tab an entry is under, how a page groups them, and what is left of one that was
 * just ticked off or put off while it can still be undone. Pure, the same on both clients (design/usecases/inbox.json).
 */
import { topicOf, topicOfSession } from "./topics.js";

/** @typedef {import("./attention.js").Session} Session */
/** @typedef {import("./attention.js").Snapshot} Snapshot */
/** @typedef {import("./topics.js").Topic} Topic */

/** @typedef {"todo" | "unread" | "later"} Tab */
/** @typedef {"sessions" | "topics" | "tasks" | "plugins"} MatterType */
/** @typedef {"open" | "later"} MatterState */

/**
 * One matter. `waits`: its agent stands still until it is answered, so it cannot be ticked off. `card`: the kind of
 * request. `reason`: why a run failed. `preview`: the text that came with it, as written.
 * @typedef {{
 *   id: string, domain: string, kind: "pending" | "error" | "done", state: MatterState, version: number,
 *   session?: string, task?: string, topic?: string, plugin?:string,pluginName?:string,pluginAccount?:string,pluginIcon?:string,event?:{count:number,actor?:string | undefined,source?:string | undefined,test:boolean,type:string},device?:string, root?: string, request: string, card?: string, waits: boolean,
 *   reason?: string, preview?: string, title: string, agent?: Session["agent"], at: string, seen: boolean,
 * }} Matter
 */

/**
 * An entry the user just moved: as it was, and where it went (`done`: ticked off). `back`: they took that back, and
 * the hub has not said so yet.
 * @typedef {{ entry: Matter, to: "done" | MatterState, back?: true }} Moved
 */
/** By entry id. @typedef {Readonly<Record<string, Moved>>} Moves */

/** @type {readonly Tab[]} */
export const TABS = ["todo", "unread", "later"];
/** In the order the page has them. @type {readonly MatterType[]} */
export const MATTER_TYPES = ["sessions", "topics", "tasks", "plugins"];
/** How long an entry that was ticked off or put off stays where it was, to be taken back. */
export const UNDO_MS = 5000;

/** @param {Matter} entry @returns {Tab} */
export const tabOf = (entry) => (entry.state === "later" ? "later" : entry.kind === "done" ? "unread" : "todo");

/**
 * Only a live inbox can make a question appear automatically. A user can always reopen it explicitly.
 * @param {boolean} enabled @param {boolean} live @param {string|undefined} state @param {boolean} dismissed
 */
export const showQuestion = (enabled, live, state, dismissed) => (enabled ? live && state === "open" : !dismissed);

/** @param {Matter} entry */
export const asyncQuestion = (entry) => entry.kind === "pending" && entry.card === "question" && !entry.waits;

/** @param {Snapshot} snap @param {Matter} entry @returns {Session | undefined} */
export const matterSession = (snap, entry) => snap.sessions.find((s) => s.id === entry.session) ?? snap.archived.find((s) => s.id === entry.session);

/** The topic its session is in. @param {Snapshot} snap @param {Matter} entry @returns {Topic | undefined} */
export function matterTopic(snap, entry) {
  if (entry.session === undefined) return undefined;
  return topicOfSession(snap, entry.session) ?? (entry.topic === undefined || matterSession(snap, entry) ? undefined : topicOf(snap, entry.topic));
}

/** @param {Snapshot} snap @param {Matter} entry @returns {MatterType} */
export function typeOf(snap, entry) {
  if (entry.event) return "plugins";
  if (matterTopic(snap, entry)) return "topics";
  return entry.task !== undefined || matterSession(snap, entry)?.task !== undefined ? "tasks" : "sessions";
}

/**
 * Whether a move still counts. Not once the hub has the entry back where it was (it was taken back there, or something
 * new came of the matter), nor once one that was only put elsewhere is gone: it is over, and there is nothing to undo.
 * @param {readonly Matter[]} entries @param {Moved} moved
 */
export function holds(entries, { entry, to, back }) {
  const now = entries.find((e) => e.id === entry.id);
  if (now === undefined) return to === "done";
  return now.version <= entry.version || (back ? now.state !== entry.state : now.state === to);
}

/**
 * The entries with what the user just moved where it went; the hub may not have said so yet.
 * @param {readonly Matter[]} entries @param {Moves} moves @returns {Matter[]}
 */
export function settled(entries, moves) {
  const moved = Object.values(moves).filter((move) => holds(entries, move));
  const ids = new Set(moved.map(({ entry }) => entry.id));
  return [...entries.filter((entry) => !ids.has(entry.id)), ...moved.flatMap(({ entry, to, back }) => (back ? [entry] : to === "done" ? [] : [{ ...entry, state: to }]))];
}

/**
 * What the icon shows: how many wait for the user, or only that there is something to read. Every domain counts.
 * @param {readonly Matter[]} entries @param {Moves} [moves] @returns {{ todo: number, unread: boolean }}
 */
export function inboxMark(entries, moves = {}) {
  const now = settled(entries, moves).map(tabOf);
  return { todo: now.filter((tab) => tab === "todo").length, unread: now.includes("unread") };
}

/**
 * A row. `moved`: just ticked off or put off, there only to be taken back.
 * @typedef {{ entry: Matter, moved: boolean }} MatterRow
 * @typedef {{ topic: Topic, rows: MatterRow[], count: number }} TopicRows
 * @typedef {{ type: MatterType, rows: MatterRow[], topics: TopicRows[] }} Group
 * @typedef {{ groups: Group[], tabs: Record<Tab, number>, types: Record<MatterType, number>, elsewhere: number }} InboxView
 */

/**
 * A page of the inbox: its groups with the newest first, how many each tab and each type has, and how many wait in
 * the domains the filter hides. Rows that only wait to be taken back count nowhere.
 * @param {Snapshot} snap
 * @param {readonly Matter[]} entries
 * @param {{ tab: Tab, type: MatterType | null, scope: string | null }} at
 * @param {Moves} [moves]
 * @returns {InboxView}
 */
export function inboxView(snap, entries, { tab, type, scope }, moves = {}) {
  const now = settled(entries, moves);
  /** @param {Matter} entry */
  const typed = (entry) => type === null || typeOf(snap, entry) === type;
  /** @param {Matter} entry */
  const shown = (entry) => scope === null || entry.domain === scope;
  const here = now.filter(shown);
  /** @param {(entry: Matter) => boolean} is */
  const count = (is) => here.filter(is).length;
  const left = Object.values(moves).filter((moved) => !moved.back && tabOf(moved.entry) === tab && holds(entries, moved) && shown(moved.entry));
  const rows = [...here.filter((entry) => tabOf(entry) === tab).map((entry) => ({ entry, moved: false })), ...left.map(({ entry }) => ({ entry, moved: true }))]
    .filter((row) => typed(row.entry))
    .sort((a, b) => b.entry.at.localeCompare(a.entry.at) || b.entry.id.localeCompare(a.entry.id));
  return {
    groups: MATTER_TYPES.flatMap((of) => {
      const mine = rows.filter((row) => typeOf(snap, row.entry) === of);
      return mine.length === 0 ? [] : [{ type: of, rows: mine, topics: of === "topics" ? byTopic(snap, mine) : [] }];
    }),
    tabs: { todo: count((e) => tabOf(e) === "todo" && typed(e)), unread: count((e) => tabOf(e) === "unread" && typed(e)), later: count((e) => tabOf(e) === "later" && typed(e)) },
    types: {
      sessions: count((e) => tabOf(e) === tab && typeOf(snap, e) === "sessions"),
      topics: count((e) => tabOf(e) === tab && typeOf(snap, e) === "topics"),
      plugins: count((e) => tabOf(e) === tab && typeOf(snap, e) === "plugins"),
      tasks: count((e) => tabOf(e) === tab && typeOf(snap, e) === "tasks"),
    },
    elsewhere: tab === "todo" ? now.filter((entry) => !shown(entry) && tabOf(entry) === "todo" && typed(entry)).length : 0,
  };
}

/** The topics of these rows, the one with the newest first. @param {Snapshot} snap @param {readonly MatterRow[]} rows @returns {TopicRows[]} */
function byTopic(snap, rows) {
  /** @type {Map<string, TopicRows>} */
  const topics = new Map();
  for (const row of rows) {
    const topic = matterTopic(snap, row.entry);
    if (!topic) continue;
    const at = topics.get(topic.id) ?? { topic, rows: [], count: 0 };
    topics.set(topic.id, { topic, rows: [...at.rows, row], count: at.count + (row.moved ? 0 : 1) });
  }
  return [...topics.values()];
}
