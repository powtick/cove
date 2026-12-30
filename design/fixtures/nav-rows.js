// @ts-check
/**
 * The rows of the session list (components §1), from its tree (navigation.js): which sessions a repository lists, what
 * is folded, what a folded row still says, and where a row can be moved. Pure, the same on both clients
 * (design/usecases/session-rows.json).
 */
import { leadOf } from "./attention.js";
import { orderKey } from "./navigation.js";

/** @typedef {import("./attention.js").Snapshot} Snapshot */
/** @typedef {import("./attention.js").Tree} Tree */
/** @typedef {import("./attention.js").SessionNode} SessionNode */
/** @typedef {import("./attention.js").GroupNode} GroupNode */
/** @typedef {import("./attention.js").BranchNode} BranchNode */
/** @typedef {import("./navigation.js").Layout} Layout */
/** @typedef {import("./navigation.js").Navigation} Navigation */
/** @typedef {import("./navigation.js").RepoNode} RepoNode */
/** @typedef {import("./navigation.js").DeviceNode} DeviceNode */
/** @typedef {import("./navigation.js").Placed} Placed */
/** @typedef {import("./topics.js").Topic} Topic */

/** How many sessions a repository lists when nothing in it asks for more: the ones opened last. */
export const RECENT = 5;

/**
 * A session's row. `depth`: how many senders it is under, which its `level` counts in. `kids`: the sessions it sent out that are listed under it, all the way down;
 * `expanded` while they show, else `lead` is the one among them that waits for the user or failed. `under`: where the
 * session that sent it out works. `topic`: it is listed at the end, with the sessions in topics.
 * @typedef {Placed & { kind: "session", key: string, level: number, group: GroupNode, depth: number, kids: number, expanded: boolean, lead: SessionNode | null, under?: Placed, topic?: Topic }} SessionRow
 */
/**
 * One row of the list. Keys: `pins`; `n:<device>`; `g:<group>` (a pinned repository moves under "Pinned" with the
 * same key, `underPins`); `b:<branch>`; `s:<session>`; `more:<group>`; `topics`; `archive`; `a:<session>`. `lead`: what
 * a folded row shows at its end, the most urgent conversation inside (null with nothing to show). `primary`: a branch
 * row for the primary checkout, which is otherwise merged into its repository's row. `level`: how deep it is, from 1.
 * @typedef {{ kind: "pins", key: string, level: number, expanded: boolean, lead: SessionNode | null }
 *   | { kind: "device", key: string, level: number, node: DeviceNode, expanded: boolean, lead: SessionNode | null }
 *   | { kind: "group", key: string, level: number, group: GroupNode, repo: RepoNode, expanded: boolean, lead: SessionNode | null, underPins: boolean }
 *   | { kind: "branch", key: string, level: number, group: GroupNode, repo: RepoNode, branch: BranchNode, primary: boolean, expanded: boolean, lead: SessionNode | null }
 *   | SessionRow
 *   | { kind: "more", key: string, level: number, repo: RepoNode, count: number, lead: SessionNode | null }
 *   | { kind: "topics", key: string, level: number, count: number, expanded: boolean, lead: SessionNode | null }
 *   | { kind: "archive", key: string, level: number, count: number, open: boolean }
 *   | { kind: "archived", key: string, level: number, node: SessionNode }} NavRow
 */

/** A folded row's end: the most urgent conversation inside, when it is worth a mark (out of reach: the hollow ring). @param {readonly SessionNode[]} nodes */
function shown(nodes) {
  const lead = leadOf([...nodes]);
  return lead && (lead.attention !== "idle" || lead.offline) ? lead : null;
}

/** @param {SessionNode} node */
const calls = (node) => !node.offline && (node.attention === "needs_you" || node.attention === "error");

/** The most urgent that waits for the user or failed. @param {readonly SessionNode[]} nodes */
export const callOf = (nodes) => leadOf(nodes.filter(calls));

/**
 * The rows the list shows, top to bottom. `expanded` holds only the user's choices: without one, what holds sessions
 * where they work is open, and the ones sent out by another and the ones in topics are folded, unless the session on
 * screen (`open`) is among them. Searching expands everything. The archive's rows follow its own row only while it is
 * open or searching.
 * @param {Navigation} nav
 * @param {{ expanded: Record<string, boolean>, archiveOpen: boolean, searching: boolean, open?: string | null }} state
 * @returns {NavRow[]}
 */
export function navRows(nav, state) {
  /** @type {NavRow[]} */
  const rows = [];
  /** @param {string} key */
  const isOpen = (key) => state.searching || state.expanded[key] !== false;

  /** The session and all listed under it. @param {SessionNode} node @returns {SessionNode[]} */
  const within = (node) => [node, ...(nav.sent.get(node.session.id) ?? []).flatMap((kid) => within(kid.node))];
  /** @param {readonly SessionNode[]} nodes */
  const onScreen = (nodes) => nodes.some((n) => n.session.id === state.open);
  /** @param {RepoNode} repo */
  const repoNodes = (repo) => repo.branches.flatMap((b) => b.sessions).flatMap(within);
  /** @param {readonly RepoNode[]} repos */
  const nodesIn = (repos) => repos.flatMap(repoNodes);

  /** @param {Placed} at @param {number} level @param {Placed} [under] @param {number} [depth] */
  const sessionRows = (at, level, under, depth = 0) => {
    const key = `s:${at.node.session.id}`;
    const kids = nav.sent.get(at.node.session.id) ?? [];
    const inside = within(at.node).slice(1);
    const expanded = kids.length > 0 && (state.expanded[key] ?? onScreen(inside));
    rows.push({ kind: "session", key, level, group: at.repo.group, ...at, depth, kids: inside.length, expanded, lead: expanded ? null : callOf(inside), ...(under ? { under } : {}) });
    if (expanded) for (const kid of kids) sessionRows(kid, level + 1, at, depth + 1);
  };

  /** The sessions a repository leaves out: all but the last opened and the ones going on. @param {RepoNode} repo @returns {SessionNode[]} */
  const leftOut = (repo) => {
    const all = repo.branches.flatMap((b) => b.sessions);
    const recent = new Set([...all].sort((a, b) => b.session.opened_at.localeCompare(a.session.opened_at)).slice(0, RECENT));
    const rest = all.filter((node) => {
      const nodes = within(node);
      return !recent.has(node) && !onScreen(nodes) && !nodes.some((n) => n.attention === "needs_you" || n.attention === "error" || n.attention === "working");
    });
    // A row for one session takes as much room as the session.
    return rest.length > 1 ? rest : [];
  };

  /** What a repository lists. @param {RepoNode} repo @param {number} level @param {boolean} whole every session, and a row for every branch */
  const branchRows = (repo, level, whole) => {
    const out = new Set(whole || repo.group.home ? [] : leftOut(repo));
    for (const [i, branch] of repo.branches.entries()) {
      const sessions = branch.sessions.filter((node) => !out.has(node));
      if (sessions.length === 0) continue;
      const primary = repo.mainBranch !== undefined && branch.worktree.branch === repo.mainBranch;
      // A plain folder's sessions and the leading primary checkout's sit right under the repository's row.
      const headed = branch.worktree.branch !== "" && ((whole && !state.searching) || !(primary && i === 0));
      const key = `b:${branch.key}`;
      const expanded = !headed || isOpen(key);
      if (headed) rows.push({ kind: "branch", key, level, group: repo.group, repo, branch, primary, expanded, lead: expanded ? null : shown(sessions.flatMap(within)) });
      if (expanded) for (const node of sessions) sessionRows({ repo, branch, node }, headed ? level + 1 : level);
    }
    if (out.size > 0) rows.push({ kind: "more", key: `more:${repo.key}`, level, repo, count: out.size, lead: shown([...out].flatMap(within)) });
  };

  /** @param {RepoNode} repo @param {boolean} underPins */
  const repoRows = (repo, underPins) => {
    const key = `g:${repo.key}`;
    const expanded = repo.branches.length > 0 && isOpen(key);
    rows.push({ kind: "group", key, level: 2, group: repo.group, repo, expanded, lead: expanded ? null : shown(repoNodes(repo)), underPins });
    if (expanded) branchRows(repo, 3, state.searching);
  };

  if (nav.only) {
    // One repository: its device, then all it has.
    rows.push({ kind: "device", key: `n:${nav.only.device.key}`, level: 1, node: { ...nav.only.device, repos: [] }, expanded: false, lead: null });
    branchRows(nav.only.repo, 2, true);
  } else {
    if (nav.pinned.length > 0) {
      const expanded = isOpen("pins");
      rows.push({ kind: "pins", key: "pins", level: 1, expanded, lead: expanded ? null : shown(nodesIn(nav.pinned)) });
      if (expanded) for (const repo of nav.pinned) repoRows(repo, true);
    }
    for (const device of nav.devices) {
      const key = `n:${device.key}`;
      const expanded = device.repos.length > 0 && isOpen(key);
      rows.push({ kind: "device", key, level: 1, node: device, expanded, lead: expanded ? null : shown(nodesIn(device.repos)) });
      if (expanded) for (const repo of device.repos) repoRows(repo, false);
    }
  }
  if (nav.topics.length > 0) {
    const nodes = nav.topics.map((x) => x.node);
    const expanded = state.expanded["topics"] ?? onScreen(nodes);
    rows.push({ kind: "topics", key: "topics", level: 1, count: nodes.length, expanded, lead: expanded ? null : callOf(nodes) });
    if (expanded) for (const x of nav.topics) rows.push({ kind: "session", key: `s:${x.node.session.id}`, level: 2, group: x.repo.group, ...x, depth: 0, kids: 0, expanded: false, lead: null });
  }
  if (nav.archived.length > 0) {
    const archiveOpen = state.searching || state.archiveOpen;
    rows.push({ kind: "archive", key: "archive", level: 1, count: nav.archived.length, open: archiveOpen });
    if (archiveOpen) for (const node of nav.archived) rows.push({ kind: "archived", key: `a:${node.session.id}`, level: 2, node });
  }
  return rows;
}

/**
 * The rows a session is under, all to be open when it is opened: its worktree, repository and device (or Pinned), the
 * sessions that sent it out, or the ones in topics.
 * @param {Navigation} nav
 * @param {string} session
 * @returns {string[]}
 */
export function rowsAbove(nav, session) {
  if (nav.topics.some((x) => x.node.session.id === session)) return ["topics"];
  /** @type {string[]} */
  const above = [];
  let at = session;
  for (;;) {
    const sender = [...nav.sent].find(([, kids]) => kids.some((kid) => kid.node.session.id === at))?.[0];
    if (sender === undefined || above.includes(`s:${sender}`)) break;
    above.push(`s:${sender}`);
    at = sender;
  }
  /** @param {readonly RepoNode[]} repos @returns {string[] | undefined} */
  const inside = (repos) => {
    for (const repo of repos) for (const branch of repo.branches) if (branch.sessions.some((n) => n.session.id === at)) return [`b:${branch.key}`, `g:${repo.key}`];
    return undefined;
  };
  const pinned = inside(nav.pinned);
  if (pinned) return [...above, ...pinned, "pins"];
  for (const device of nav.devices) {
    const keys = inside(device.repos);
    if (keys) return [...above, ...keys, `n:${device.key}`];
  }
  return above;
}

/**
 * The repositories the list can be narrowed to, by device in this client's order, the ones with sessions first. `call`:
 * the most urgent session in it that waits for the user or failed, in a topic or not.
 * @param {Navigation} nav the whole list's, not narrowed
 * @param {Tree} tree
 * @returns {{ device: DeviceNode, repos: { key: string, name: string, busy: boolean, call: SessionNode | null }[] }[]}
 */
export function repoChoices(nav, tree) {
  const groups = new Map(tree.groups.map((g) => [g.key, g]));
  /** @type {Map<string, DeviceNode>} */
  const devices = new Map(nav.devices.map((d) => [d.key, d]));
  return nav.order.flatMap((id) => {
    const own = [...groups.values()].filter((g) => g.machine.id === id && !g.home);
    const first = own[0];
    if (!first) return [];
    // A device whose repositories are all pinned is not in the list, but its repositories can be picked.
    const device = devices.get(id) ?? { key: id, machine: first.machine, domain: first.domain, repos: [], order: own.map((g) => g.key) };
    const rank = new Map(device.order.map((key, i) => [key, i]));
    const repos = own
      .sort((a, b) => (rank.get(a.key) ?? 0) - (rank.get(b.key) ?? 0))
      .map((g) => {
        const nodes = g.branches.flatMap((b) => b.sessions);
        return { key: g.key, name: g.repo, busy: nodes.length > 0, call: callOf(nodes) };
      })
      .sort((a, b) => Number(b.busy) - Number(a.busy));
    return [{ device, repos }];
  });
}

/**
 * Where a row sits among its siblings for reordering: its order group, its id there, and the whole group's ids in
 * order (hidden ones included: a pinned repository, a session left out). Null for a row that cannot move: "Pinned",
 * the ends of the list, a session under another, or a row alone among its siblings.
 * @param {Navigation} nav
 * @param {Layout} layout
 * @param {NavRow} row
 * @param {readonly NavRow[]} rows the rows shown
 * @returns {{ key: string, id: string, all: string[], visible: string[] } | null}
 */
export function sortableOf(nav, layout, row, rows) {
  const place = siblingsOf(nav, layout, row, rows);
  return place && place.visible.length > 1 ? place : null;
}

/** @param {Navigation} nav @param {Layout} layout @param {NavRow} row @param {readonly NavRow[]} rows */
function siblingsOf(nav, layout, row, rows) {
  switch (row.kind) {
    case "device":
      return { key: orderKey.devices(), id: row.node.key, all: nav.order, visible: nav.only ? [row.node.key] : nav.devices.map((d) => d.key) };
    case "group": {
      if (row.group.home) return null;
      if (row.underPins) return { key: orderKey.pins(), id: row.repo.key, all: layout.pins, visible: nav.pinned.map((r) => r.key) };
      const device = nav.devices.find((d) => d.key === row.group.machine.id);
      return device ? { key: orderKey.repos(device.key), id: row.repo.key, all: device.order, visible: device.repos.filter((r) => !r.group.home).map((r) => r.key) } : null;
    }
    case "branch": {
      const visible = rows.flatMap((r) =>
        r.kind === "session" && r.depth === 0 && !r.topic && r.repo.key === row.repo.key ? [r.branch.key] : r.kind === "branch" && r.repo.key === row.repo.key ? [r.branch.key] : [],
      );
      return { key: orderKey.branches(row.group.key), id: row.branch.key, all: row.repo.branches.map((b) => b.key), visible: [...new Set(visible)] };
    }
    case "session": {
      if (row.depth > 0 || row.topic) return null;
      const visible = rows.flatMap((r) => (r.kind === "session" && r.depth === 0 && !r.topic && r.branch.key === row.branch.key ? [r.node.session.id] : []));
      return { key: orderKey.sessions(row.branch.key), id: row.node.session.id, all: row.branch.sessions.map((s) => s.session.id), visible };
    }
    default:
      return null;
  }
}
