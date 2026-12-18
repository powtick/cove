// @ts-check
/**
 * The one session list across every joined domain (components §1): an optional "Pinned" section of repositories,
 * then each domain → its devices → their repositories → the primary checkout and extra worktrees → sessions.
 *
 * Pure: no clock, DOM or storage. The order and pins are this client's own (`Layout`), kept on the client and never
 * written to a hub; every id in them is domain-qualified (a domain id, or a device, repository, branch or session key
 * that starts with its device's scoped id), so equal ids on two hubs never meet.
 */
import { branchKey, buildTree, filterTree, groupKey, hasChat, leadOf } from "./attention.js";

/** @typedef {import("./attention.js").Snapshot} Snapshot */
/** @typedef {import("./attention.js").Tree} Tree */
/** @typedef {import("./attention.js").GroupNode} GroupNode */
/** @typedef {import("./attention.js").BranchNode} BranchNode */
/** @typedef {import("./attention.js").SessionNode} SessionNode */
/** @typedef {import("./attention.js").Machine} Machine */
/** @typedef {import("./attention.js").Domain} Domain */
/** @typedef {import("./attention.js").Session} Session */

/**
 * This client's order and pins. `orders` maps an order group (`orderKey`) to its item ids, earliest first; ids not in
 * it keep their natural order after the listed ones. `pins` lists pinned repositories (group keys), top first.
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
  domains: () => "domains",
  /** @param {string} domain */
  devices: (domain) => `devices/${domain}`,
  /** @param {string} machine */
  repos: (machine) => `repos/${machine}`,
  /** @param {string} group */
  branches: (group) => `branches/${group}`,
  /** @param {string} branch */
  sessions: (branch) => `sessions/${branch}`,
  pins: () => "pins",
};

/**
 * Items in the layout's order for `key`: listed ids first, in their listed order; the rest after them, as they came.
 * @template T
 * @param {Layout} layout
 * @param {string} key
 * @param {readonly T[]} items
 * @param {(item: T) => string} id
 * @returns {T[]}
 */
function inOrder(layout, key, items, id) {
  const order = key === orderKey.pins() ? layout.pins : (layout.orders[key] ?? []);
  const rank = new Map(order.map((x, i) => [x, i]));
  return items
    .map((item, i) => ({ item, i, r: rank.get(id(item)) ?? order.length }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.item);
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
  const full = [...saved, ...all.filter((id) => !known.has(id))];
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
 * @typedef {{ key: string, machine: Machine, repos: RepoNode[], order: string[] }} DeviceNode
 */
/**
 * `order`: every device of the domain in this client's order, those hidden while their repositories are all pinned
 * included, so a move among the others keeps their slots.
 * @typedef {{ key: string, domain: Domain, devices: DeviceNode[], order: string[] }} DomainNode
 */
/**
 * `order`: every domain in this client's order, those with nothing to list included.
 * @typedef {{ pinned: RepoNode[], domains: DomainNode[], archived: SessionNode[], order: string[] }} Navigation
 */

/**
 * The list's tree in this client's order. `tree` is the snapshot's (filtered while searching): every device stays,
 * with or without repositories, except while searching, when only devices with matches do; a device whose every
 * repository is pinned and a domain with no device left are not shown.
 * @param {Snapshot} snap
 * @param {Tree} tree
 * @param {Layout} layout
 * @param {boolean} [searching]
 * @returns {Navigation}
 */
export function navigationOf(snap, tree, layout, searching = false) {
  const pinned = new Set(layout.pins);
  /** @type {Map<string, GroupNode[]>} */
  const groupsOn = new Map();
  for (const g of tree.groups) groupsOn.set(g.machine.id, [...(groupsOn.get(g.machine.id) ?? []), g]);
  /** @type {Map<string, string>} */
  const mains = new Map();
  for (const w of snap.worktrees) if (w.main) mains.set(groupKey(w), w.branch);

  /** @param {GroupNode} g @returns {RepoNode} */
  const repo = (g) => {
    const main = mains.get(g.key);
    /** @param {BranchNode} b */
    const primary = (b) => (main !== undefined && b.worktree.branch === main ? 0 : 1);
    // The primary checkout leads until this client moves it.
    const natural = [...g.branches].sort((a, b) => primary(a) - primary(b));
    const branches = inOrder(layout, orderKey.branches(g.key), natural, (b) => b.key).map((b) => ({ ...b, sessions: inOrder(layout, orderKey.sessions(b.key), b.sessions, (s) => s.session.id) }));
    return { key: g.key, group: g, ...(main ? { mainBranch: main } : {}), branches, pinned: pinned.has(g.key) };
  };

  /** @type {DomainNode[]} */
  const domains = [];
  const domainOrder = inOrder(layout, orderKey.domains(), snap.domains, (d) => d.id);
  for (const domain of domainOrder) {
    /** @type {DeviceNode[]} */
    const devices = [];
    const machines = inOrder(
      layout,
      orderKey.devices(domain.id),
      snap.machines.filter((m) => m.domain === domain.id),
      (m) => m.id,
    );
    for (const machine of machines) {
      const all = inOrder(layout, orderKey.repos(machine.id), groupsOn.get(machine.id) ?? [], (g) => g.key);
      const local = all.filter((g) => !pinned.has(g.key));
      if ((all.length > 0 || searching) && local.length === 0) continue;
      devices.push({ key: machine.id, machine, repos: local.map(repo), order: all.map((g) => g.key) });
    }
    if (devices.length > 0) domains.push({ key: domain.id, domain, devices, order: machines.map((m) => m.id) });
  }
  const byKey = new Map(tree.groups.map((g) => [g.key, g]));
  const pins = layout.pins.flatMap((key) => {
    const g = byKey.get(key);
    return g ? [repo(g)] : [];
  });
  return { pinned: pins, domains, archived: tree.archived, order: domainOrder.map((d) => d.id) };
}

/**
 * The list's tree for a snapshot: every domain, filtered by `query` (title, repository, branch, device) when there is
 * one. While searching nothing can be reordered (the rows are not all there).
 * @param {Snapshot} snap
 * @param {Layout} layout
 * @param {string} [query]
 * @returns {Navigation}
 */
export function navigation(snap, layout, query = "") {
  const searching = query.trim() !== "";
  const tree = buildTree(conversationsOf(snap));
  return navigationOf(snap, searching ? filterTree(tree, query, snap) : tree, layout, searching);
}

/**
 * What the list, its archive and its search hold: conversations. A plain terminal is no conversation; it is opened
 * from its checkout's menu (`terminalsAt`) and never listed (components §1).
 * @param {Snapshot} snap
 * @returns {Snapshot}
 */
export function conversationsOf(snap) {
  return { ...snap, sessions: snap.sessions.filter((s) => hasChat(s.agent)), archived: snap.archived.filter((s) => hasChat(s.agent)) };
}

/**
 * The running terminals of a repository (every checkout of it) or of one checkout, oldest first: what its menu offers
 * to open again.
 * @param {Snapshot} snap
 * @param {{ repo: string } | { branch: string }} place a repository's group key, or a checkout's branch key
 * @returns {Session[]}
 */
export function terminalsAt(snap, place) {
  return snap.sessions.filter((s) => !hasChat(s.agent) && ("repo" in place ? groupKey(s) === place.repo : branchKey(s) === place.branch));
}

/**
 * A running terminal as its checkout's menu names it: its title, and the branch it is on when that isn't the
 * checkout's own (a repository's menu lists every checkout's; a plain folder has no branch).
 * @param {{ title: string, branch: string }} terminal
 * @param {string | undefined} branch the checkout's branch (a repository: its primary checkout's)
 * @returns {string}
 */
export function terminalLabel(terminal, branch) {
  return terminal.branch && terminal.branch !== branch ? `${terminal.title} · ${terminal.branch}` : terminal.title;
}

/**
 * One row of the list. Keys: `pins`; `d:<domain>`; `n:<device>`; `g:<group>` (a pinned repository moves under
 * "Pinned" with the same key, `underPins`); `b:<branch>`; `s:<session>`; `archive`; `a:<session>`. `lead`: what a folded row shows at its end,
 * the most urgent session inside (null with nothing to show). `primary`: a branch row for the primary checkout, which
 * is otherwise merged into its repository's row. `headed`: a session whose branch has its own row (otherwise it sits
 * right under the repository's row, one level up).
 * @typedef {{ kind: "pins", key: string, expanded: boolean, lead: SessionNode | null }
 *   | { kind: "domain", key: string, node: DomainNode, expanded: boolean, lead: SessionNode | null }
 *   | { kind: "device", key: string, node: DeviceNode, expanded: boolean, lead: SessionNode | null }
 *   | { kind: "group", key: string, group: GroupNode, repo: RepoNode, expanded: boolean, lead: SessionNode | null, underPins: boolean }
 *   | { kind: "branch", key: string, group: GroupNode, repo: RepoNode, branch: BranchNode, primary: boolean, expanded: boolean, lead: SessionNode | null }
 *   | { kind: "session", key: string, group: GroupNode, repo: RepoNode, branch: BranchNode, node: SessionNode, headed: boolean }
 *   | { kind: "archive", key: string, count: number, open: boolean }
 *   | { kind: "archived", key: string, node: SessionNode }} NavRow
 */

/** @param {RepoNode} r */
const repoSessions = (r) => r.branches.flatMap((b) => b.sessions);
/** @param {DeviceNode} d */
const deviceSessions = (d) => d.repos.flatMap(repoSessions);

/** A folded row's end: the most urgent session inside, when it is worth a mark (out of reach: the hollow ring). @param {SessionNode[]} nodes */
function shown(nodes) {
  const lead = leadOf(nodes);
  return lead && (lead.attention !== "idle" || lead.offline) ? lead : null;
}

/**
 * The rows the list shows, top to bottom. `expanded` holds only the user's choices (a missing key is expanded);
 * searching expands everything. The archive's rows follow its own row only while it is open or searching.
 * @param {Navigation} nav
 * @param {{ expanded: Record<string, boolean>, archiveOpen: boolean, searching: boolean }} state
 * @returns {NavRow[]}
 */
export function navRows(nav, state) {
  /** @type {NavRow[]} */
  const rows = [];
  /** @param {string} key */
  const open = (key) => state.searching || state.expanded[key] !== false;

  /** @param {RepoNode} repo @param {boolean} underPins */
  const repoRows = (repo, underPins) => {
    const key = `g:${repo.key}`;
    const expanded = repo.branches.length > 0 && open(key);
    rows.push({ kind: "group", key, group: repo.group, repo, expanded, lead: expanded ? null : shown(repoSessions(repo)), underPins });
    if (!expanded) return;
    for (const [i, branch] of repo.branches.entries()) {
      const primary = repo.mainBranch !== undefined && branch.worktree.branch === repo.mainBranch;
      // A plain folder's sessions and the leading primary checkout's sit right under the repository's row.
      const headed = branch.worktree.branch !== "" && !(primary && i === 0);
      const bkey = `b:${branch.key}`;
      const branchOpen = !headed || open(bkey);
      if (headed) {
        rows.push({ kind: "branch", key: bkey, group: repo.group, repo, branch, primary, expanded: branchOpen, lead: branchOpen ? null : shown(branch.sessions) });
      }
      if (!branchOpen) continue;
      for (const node of branch.sessions) rows.push({ kind: "session", key: `s:${node.session.id}`, group: repo.group, repo, branch, node, headed });
    }
  };

  if (nav.pinned.length > 0) {
    const expanded = open("pins");
    rows.push({ kind: "pins", key: "pins", expanded, lead: expanded ? null : shown(nav.pinned.flatMap(repoSessions)) });
    if (expanded) for (const repo of nav.pinned) repoRows(repo, true);
  }
  for (const d of nav.domains) {
    const key = `d:${d.key}`;
    const expanded = open(key);
    rows.push({ kind: "domain", key, node: d, expanded, lead: expanded ? null : shown(d.devices.flatMap(deviceSessions)) });
    if (!expanded) continue;
    for (const device of d.devices) {
      const nkey = `n:${device.key}`;
      const deviceOpen = device.repos.length > 0 && open(nkey);
      rows.push({ kind: "device", key: nkey, node: device, expanded: deviceOpen, lead: deviceOpen ? null : shown(deviceSessions(device)) });
      if (deviceOpen) for (const repo of device.repos) repoRows(repo, false);
    }
  }
  if (nav.archived.length > 0) {
    const archiveOpen = state.searching || state.archiveOpen;
    rows.push({ kind: "archive", key: "archive", count: nav.archived.length, open: archiveOpen });
    if (archiveOpen) for (const node of nav.archived) rows.push({ kind: "archived", key: `a:${node.session.id}`, node });
  }
  return rows;
}

/**
 * Where a row sits among its siblings for reordering: its order group, its id there, and the whole group's ids in
 * order (hidden pinned repositories included). Null for a row that cannot move: "Pinned", the archive, a row while
 * searching, or a row alone among its siblings.
 * @param {Navigation} nav
 * @param {Layout} layout
 * @param {NavRow} row
 * @returns {{ key: string, id: string, all: string[], visible: string[] } | null}
 */
export function sortableOf(nav, layout, row) {
  /** @type {{ key: string, id: string, all: string[], visible: string[] } | null} */
  let place = null;
  if (row.kind === "domain") {
    place = { key: orderKey.domains(), id: row.node.key, all: nav.order, visible: nav.domains.map((d) => d.key) };
  } else if (row.kind === "device") {
    const domain = nav.domains.find((d) => d.devices.some((x) => x.key === row.node.key));
    if (domain) place = { key: orderKey.devices(domain.key), id: row.node.key, all: domain.order, visible: domain.devices.map((d) => d.key) };
  } else if (row.kind === "group") {
    if (row.underPins) {
      const ids = nav.pinned.map((r) => r.key);
      place = { key: orderKey.pins(), id: row.repo.key, all: layout.pins, visible: ids };
    } else {
      const device = nav.domains.flatMap((d) => d.devices).find((d) => d.repos.some((r) => r.key === row.repo.key));
      if (device) {
        place = { key: orderKey.repos(device.key), id: row.repo.key, all: device.order, visible: device.repos.map((r) => r.key) };
      }
    }
  } else if (row.kind === "branch" || row.kind === "session") {
    const ids = row.kind === "branch" ? row.repo.branches.map((b) => b.key) : row.branch.sessions.map((s) => s.session.id);
    const key = row.kind === "branch" ? orderKey.branches(row.group.key) : orderKey.sessions(row.branch.key);
    place = { key, id: row.kind === "branch" ? row.branch.key : row.node.session.id, all: ids, visible: ids };
  }
  return place && place.visible.length > 1 ? place : null;
}
