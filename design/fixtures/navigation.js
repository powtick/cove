// @ts-check
/**
 * The one session list across every joined domain (components §1): an optional "Pinned" section of repositories, then
 * each device → its repositories → the primary checkout and extra worktrees → sessions; the ones another session sent
 * out under that one, the ones in topics apart. The rows drawn from it are nav-rows.js.
 *
 * Pure: no clock, DOM or storage. The order and pins are this client's own (`Layout`), kept on the client and never
 * written to a hub; every id in them is domain-qualified (a domain id, or a device, repository, branch or session key
 * that starts with its device's scoped id), so equal ids on two hubs never meet.
 */
import { buildTree, groupKey, hasChat } from "./attention.js";
import { isOver, topicOf } from "./topics.js";

/** @typedef {import("./attention.js").Snapshot} Snapshot */
/** @typedef {import("./attention.js").Tree} Tree */
/** @typedef {import("./attention.js").GroupNode} GroupNode */
/** @typedef {import("./attention.js").BranchNode} BranchNode */
/** @typedef {import("./attention.js").SessionNode} SessionNode */
/** @typedef {import("./attention.js").Machine} Machine */
/** @typedef {import("./attention.js").Domain} Domain */
/** @typedef {import("./attention.js").Session} Session */
/** @typedef {import("./topics.js").Topic} Topic */

/**
 * This client's order and pins. `orders` maps an order group (`orderKey`) to its item ids, earliest first; ids not in
 * it keep their natural order before saved topics and after other saved groups. `pins` lists pinned repositories (group keys), top first.
 * @typedef {{ pins: string[], orders: Record<string, string[]> }} Layout
 */

/** Where a client keeps its layout (desktop: `localStorage`; iPhone: `UserDefaults`, the same shape). */
export const LAYOUT_STORE = "cove.navigation.v1";

/** @returns {Layout} */
export const emptyLayout = () => ({ pins: [], orders: {} });

/** @param {unknown} value @returns {value is string[]} */
const strings = (value) => Array.isArray(value) && value.every((x) => typeof x === "string");

/**
 * A stored layout as read back: anything malformed is dropped, duplicates keep their first place.
 * @param {unknown} raw
 * @returns {Layout}
 */
export function parseLayout(raw) {
  if (typeof raw !== "object" || raw === null) return emptyLayout();
  const { pins, orders } = /** @type {{ pins?: unknown, orders?: unknown }} */ (raw);
  /** @type {Record<string, string[]>} */
  const kept = {};
  if (typeof orders === "object" && orders !== null && !Array.isArray(orders)) {
    for (const [key, ids] of Object.entries(orders)) if (strings(ids)) kept[key] = [...new Set(ids)];
  }
  return { pins: strings(pins) ? [...new Set(pins)] : [], orders: kept };
}

/** The order groups: siblings under one parent, the only places an item can move within. */
export const orderKey = {
  topics: () => "topics",
  devices: () => "devices",
  /** @param {string} machine */
  repos: (machine) => `repos/${machine}`,
  /** @param {string} group */
  branches: (group) => `branches/${group}`,
  /** @param {string} branch */
  sessions: (branch) => `sessions/${branch}`,
  pins: () => "pins",
};

/**
 * Items in the layout's order for `key`: unlisted items keep their natural order, above saved topics and below other saved siblings.
 * @template T
 * @param {Layout} layout
 * @param {string} key
 * @param {readonly T[]} items
 * @param {(item: T) => string} id
 * @returns {T[]}
 */
function inOrder(layout, key, items, id) {
  const order = key === orderKey.pins() ? layout.pins : (layout.orders[key] ?? []);
  const unlisted = key === orderKey.topics() ? -1 : order.length;
  const rank = new Map(order.map((x, i) => [x, i]));
  return items
    .map((item, i) => ({ item, i, r: rank.get(id(item)) ?? unlisted }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.item);
}

/**
 * The mixed-domain topic list. Topic ids are already scoped in the snapshot. Filter after ordering so even the first
 * drag records the slots of ended and filtered topics (design/usecases/topic-order.json).
 * @param {readonly Topic[]} topics
 * @param {Layout} layout
 * @param {string | null} domain
 */
export function topicList(topics, layout, domain) {
  const newest = [...topics].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const ordered = inOrder(layout, orderKey.topics(), newest, (topic) => topic.id);
  const shown = ordered.filter((topic) => domain === null || topic.domain === domain);
  const going = shown.filter((topic) => !isOver(topic));
  return { all: ordered.map((topic) => topic.id), visible: going.map((topic) => topic.id), going, over: shown.filter(isOver), none: shown.length === 0 };
}

/**
 * Moves one item among its visible siblings. `all` is the whole group in its current order, items hidden from view (a
 * repository shown under "Pinned", a device whose repositories are all pinned) included: they keep their slots, so
 * unpinning one puts it back where it was. Ids the saved order has that the client doesn't see now (a domain still
 * connecting, a device not loaded yet) keep their slots too.
 * @param {Layout} layout
 * @param {string} key
 * @param {readonly string[]} all
 * @param {readonly string[]} visible
 * @param {number} from index in `visible`
 * @param {number} to index in `visible` after the move
 * @returns {Layout | null} null when nothing moves
 */
export function moveItem(layout, key, all, visible, from, to) {
  if (from === to || from < 0 || to < 0 || from >= visible.length || to >= visible.length) return null;
  if (visible.some((id) => !all.includes(id))) return null;
  const moved = [...visible];
  const [item] = moved.splice(from, 1);
  if (item === undefined) return null;
  moved.splice(to, 0, item);
  const shown = new Set(visible);
  const saved = key === orderKey.pins() ? layout.pins : (layout.orders[key] ?? []);
  const known = new Set(saved);
  const unlisted = all.filter((id) => !known.has(id));
  const full = key === orderKey.topics() ? [...unlisted, ...saved] : [...saved, ...unlisted];
  let i = 0;
  const next = full.map((id) => (shown.has(id) ? (moved[i++] ?? id) : id));
  if (key === orderKey.pins()) return { ...layout, pins: next };
  return { ...layout, orders: { ...layout.orders, [key]: next } };
}

/**
 * Pins a repository to the top of "Pinned", or unpins it. Its slot under its device is left as it was.
 * @param {Layout} layout
 * @param {string} group a group key (`groupKey`)
 * @returns {Layout}
 */
export function togglePin(layout, group) {
  const pins = layout.pins.filter((x) => x !== group);
  return { ...layout, pins: layout.pins.includes(group) ? pins : [group, ...pins] };
}

/** @typedef {"laptop" | "mini" | "studio" | "server" | "desktop"} Hardware */

/**
 * The hardware mark a device row shows (design/tokens/marks.js `HARDWARE_MARKS`): from its reported model, else the
 * words in its name, else its platform. A Linux device is a server; a Mac without a known model a desktop.
 * @param {{ name: string, platform?: string | undefined, model?: string | undefined }} machine
 * @returns {Hardware}
 */
export function hardwareOf(machine) {
  if (machine.platform === "linux") return "server";
  const words = `${machine.model ?? ""} ${machine.name}`.toLocaleLowerCase().replace(/[^a-z0-9]/g, "");
  if (words.includes("macbook") || /laptop|notebook|thinkpad/.test(words)) return "laptop";
  if (words.includes("macmini")) return "mini";
  if (words.includes("macstudio")) return "studio";
  return "desktop";
}

/**
 * A repository under its device (or under "Pinned"). `mainBranch`: the branch its primary checkout is on now, shown
 * after its name ("harbor · main"); absent for a plain folder, or before the hub has listed its checkouts.
 * @typedef {object} RepoNode
 * @property {string} key  the group key (`groupKey`): its device's scoped id and its project
 * @property {GroupNode} group
 * @property {string} [mainBranch]
 * @property {BranchNode[]} branches  in this client's order, the primary checkout among them while it has sessions
 * @property {boolean} pinned
 */

/**
 * A device and its repositories, pinned ones left out. `order`: every repository key on it in this client's order,
 * pinned ones included, so a move among the shown ones keeps the pinned ones' slots.
 * @typedef {{ key: string, machine: Machine, domain: Domain, repos: RepoNode[], order: string[] }} DeviceNode
 */
/** A session where it belongs. @typedef {{ repo: RepoNode, branch: BranchNode, node: SessionNode }} Placed */
/** A session of a topic, listed at the end. @typedef {Placed & { topic: Topic }} InTopic */
/**
 * `order`: every device in this client's order, included those hidden by the domain filter or because their
 * repositories are all pinned, so a move among the others keeps their slots. `sent`: the sessions listed under the one that sent them out, by its id.
 * `only`: the repository the list is narrowed to, wherever it is (pinned or not).
 * @typedef {{ pinned: RepoNode[], devices: DeviceNode[], archived: SessionNode[], order: string[], sent: Map<string, Placed[]>, topics: InTopic[], only: { repo: RepoNode, device: DeviceNode } | null }} Navigation
 */

/**
 * The session a session is listed under: the one that sent it out, while that one has a row of its own or under
 * another. Two that sent each other out are under neither.
 * @param {Map<string, Session>} listed
 * @returns {(session: Session) => string | undefined}
 */
function senderIn(listed) {
  /** @param {Session} s */
  const by = (s) => (s.by === undefined ? undefined : listed.get(s.by));
  return (session) => {
    const sender = by(session);
    const seen = new Set([session.id]);
    for (let at = sender; at !== undefined; at = by(at)) {
      if (seen.has(at.id)) return undefined;
      seen.add(at.id);
    }
    return sender?.id;
  };
}

/**
 * The devices in this client's order. Before 2026-12-28 they were ordered within their domain, and the domains among
 * themselves: that order is where they start from.
 * @param {Snapshot} snap
 * @param {Layout} layout
 * @returns {{ machine: Machine, domain: Domain }[]}
 */
function devicesOf(snap, layout) {
  const domains = inOrder(layout, "domains", snap.domains, (d) => d.id);
  const natural = domains.flatMap((domain) =>
    inOrder(
      layout,
      `devices/${domain.id}`,
      snap.machines.filter((m) => m.domain === domain.id),
      (m) => m.id,
    ).map((machine) => ({ machine, domain })),
  );
  return inOrder(layout, orderKey.devices(), natural, (d) => d.machine.id);
}

/**
 * The list's tree in this client's order. `tree` is the snapshot's (filtered while searching): every device stays,
 * with or without repositories, except while searching, when only devices with matches do; a device whose every
 * repository is pinned is not shown. While searching a session is where it works, whoever sent it out and whatever
 * topic it is in.
 * @param {Snapshot} snap
 * @param {Tree} tree
 * @param {Layout} layout
 * @param {{ searching?: boolean, only?: string | null, whole?: Snapshot }} [options] `only`: a repository's key;
 *   searching ignores it. `whole`: the snapshot before the domain filter, whose hidden devices keep their slots
 * @returns {Navigation}
 */
export function navigationOf(snap, tree, layout, { searching = false, only = null, whole = snap } = {}) {
  const pinned = new Set(layout.pins);
  /** @type {Map<string, GroupNode[]>} */
  const groupsOn = new Map();
  for (const g of tree.groups) {
    if (g.home) continue;
    groupsOn.set(g.machine.id, [...(groupsOn.get(g.machine.id) ?? []), g]);
  }
  /** @type {Map<string, string>} */
  const mains = new Map();
  for (const w of snap.worktrees) if (w.main) mains.set(groupKey(w), w.branch);

  const picked = searching ? undefined : tree.groups.find((g) => !g.home && g.key === only);
  const all = picked ? [picked] : tree.groups;
  const sessions = all.flatMap((g) => g.branches.flatMap((b) => b.sessions.map((s) => s.session)));
  /** @param {Session} s */
  const topicFor = (s) => (searching || s.topic === undefined ? undefined : topicOf(snap, s.topic));
  const listed = new Map(searching ? [] : sessions.filter((s) => !topicFor(s)).map((s) => [s.id, s]));
  const senderOf = senderIn(listed);
  /** @type {Map<string, Placed[]>} */
  const sent = new Map();
  /** @type {InTopic[]} */
  const topics = [];

  /** @param {GroupNode} g @returns {RepoNode} */
  const repo = (g) => {
    const main = mains.get(g.key);
    /** @param {BranchNode} b */
    const primary = (b) => (main !== undefined && b.worktree.branch === main ? 0 : 1);
    // The primary checkout leads until this client moves it.
    const natural = [...g.branches].sort((a, b) => primary(a) - primary(b));
    /** @type {RepoNode} */
    const node = { key: g.key, group: g, ...(main ? { mainBranch: main } : {}), branches: [], pinned: !g.home && pinned.has(g.key) };
    node.branches = inOrder(layout, orderKey.branches(g.key), natural, (b) => b.key).flatMap((b) => {
      const branch = { ...b, sessions: inOrder(layout, orderKey.sessions(b.key), b.sessions, (s) => s.session.id) };
      branch.sessions = branch.sessions.filter((session) => {
        const topic = topicFor(session.session);
        if (topic && (!picked || g === picked)) topics.push({ repo: node, branch, node: session, topic });
        const sender = topic ? undefined : senderOf(session.session);
        if (sender !== undefined) sent.set(sender, [...(sent.get(sender) ?? []), { repo: node, branch, node: session }]);
        return !topic && sender === undefined;
      });
      return branch.sessions.length > 0 ? [branch] : [];
    });
    return node;
  };

  // Every repository is gone through, whichever section it is in: what it sent out can be listed anywhere.
  const repos = new Map(tree.groups.map((g) => [g.key, repo(g)]));
  // A home has a row only for sessions still listed here after topic and sender grouping.
  /** @type {Map<string, RepoNode[]>} */
  const homes = new Map();
  for (const node of repos.values()) {
    if (!node.group.home || !node.branches.length) continue;
    const id = node.group.machine.id;
    homes.set(id, [...(homes.get(id) ?? []), node]);
  }
  /** @type {DeviceNode[]} */
  const devices = [];
  /** @type {Navigation["only"]} */
  let single = null;
  const machines = devicesOf(snap, layout);
  for (const { machine, domain } of machines) {
    const order = inOrder(layout, orderKey.repos(machine.id), groupsOn.get(machine.id) ?? [], (g) => g.key).map((g) => g.key);
    const local = order.filter((key) => !pinned.has(key));
    const rows = local.flatMap((key) => repos.get(key) ?? []).concat(homes.get(machine.id) ?? []);
    const device = { key: machine.id, machine, domain, repos: rows, order };
    const mine = picked && order.includes(picked.key) ? repos.get(picked.key) : undefined;
    if (mine) single = { repo: mine, device };
    if ((order.length > 0 || searching) && rows.length === 0) continue;
    devices.push(device);
  }
  const rank = new Map(snap.topics?.map((topic, i) => [topic.id, i]));
  topics.sort((a, b) => (rank.get(a.topic.id) ?? 0) - (rank.get(b.topic.id) ?? 0) || a.node.session.opened_at.localeCompare(b.node.session.opened_at));
  return {
    pinned: layout.pins.flatMap((key) => repos.get(key) ?? []).filter((r) => r.pinned),
    devices,
    archived: picked ? tree.archived.filter((n) => groupKey(n.session) === picked.key) : tree.archived,
    order: (whole === snap ? machines : devicesOf(whole, layout)).map((d) => d.machine.id),
    sent,
    topics,
    only: single,
  };
}

/**
 * The full list across all domains, in this client's order.
 * @param {Snapshot} snap
 * @param {Layout} layout
 * @param {{ only?: string | null, whole?: Snapshot }} [options]
 * @returns {Navigation}
 */
export function navigation(snap, layout, options) {
  return navigationOf(snap, buildTree(listedSnapshot(snap)), layout, options);
}

/**
 * Resolve shared terminals before any search or grouping. An agent can run in a different checkout and have
 * a different title. Once it leaves the active list, the original shell has its own row again (components §14).
 * @param {Snapshot} snap
 * @returns {Snapshot}
 */
export function listedSnapshot(snap) {
  const shared = new Set();
  for (const session of snap.sessions) if (session.shell_session) shared.add(session.shell_session);
  if (!shared.size) return snap;
  return { ...snap, sessions: snap.sessions.filter((s) => hasChat(s.agent) || !shared.has(s.id)) };
}

/**
 * One fallback for the row, its spoken name and the page title, including in the archive.
 * @param {import("./attention.js").Session} session
 * @param {import("../strings/format.js").Translate} t
 */
export function sessionTitle(session, t) {
  return session.title || t(hasChat(session.agent) ? "detail.untitled" : "agent.shell");
}

/**
 * Only conversations light the rail and qualify for the first view of a domain.
 * @param {Snapshot} snap
 * @returns {Snapshot}
 */
export function conversationsOf(snap) {
  return { ...snap, sessions: snap.sessions.filter((s) => hasChat(s.agent)), archived: snap.archived.filter((s) => hasChat(s.agent)) };
}
