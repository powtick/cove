// @ts-check
/**
 * Attention: session state and ordering for the session tree (repo → branch → session).
 *
 * The hub computes this and sends it with the list. The desktop renderer simulates the hub
 * with these pure functions. They read no clock, DOM or randomness. The snapshot supplies `now`.
 *
 * Rules (design/components.md §1):
 * - A session is in one of five states, most urgent first:
 *   needs you › error › done, not viewed › working › idle.
 * - Groups follow the projects on each device, even without sessions. Branches follow the first
 *   session opened in each; new sessions go at the end of their branch. Activity never moves rows.
 * - A collapsed branch row shows its most urgent session's state (`lead`).
 * - Branches with only idle sessions start collapsed. Only occupied checkouts appear.
 */

/** @typedef {"needs_you" | "error" | "done" | "working" | "idle"} Attention */
/** @typedef {"asking" | "failed" | "running" | "stopped"} Phase */
export const UI_AGENTS = /** @type {const} */ (["claude", "codex", "agy", "shell"]);
/** @typedef {(typeof UI_AGENTS)[number]} Agent */
/**
 * What the sample's hub answers an interrupt with (the dev panel's choice, `?interrupt=`): the turn interrupted
 * (events.md E5 2a), ended without the agent confirming it (E5 2b), or no answer yet (「正在中断」 stays).
 * @typedef {"interrupted" | "unknown" | "hold"} InterruptResult
 */

/**
 * @typedef {object} Session
 * @property {string} id
 * @property {string} machine
 * @property {string} repo
 * @property {string} branch
 * @property {Agent} agent
 * @property {string} title
 * @property {Phase} phase       asking = waiting for an answer or a permission; failed = the session itself errored
 * @property {string} since      ISO time the current phase began (for stopped: when the last turn ended)
 * @property {string} [seen_at]  ISO time the user last opened the session
 * @property {string} opened_at  ISO time the session was opened: its place in the list
 * @property {string} [closed_at] archived sessions only
 * @property {number} [backgroundCount] active root items in the session background
 * @property {string} [task]     the scheduled task that opened it (its title bar names the task)
 * @property {boolean} [branch_gone] archived: its worktree was deleted and the branch is gone too
 * @property {string} [project]  the id of the project it runs in (unique sample names can serve as their own id)
 */

/**
 * A domain. `hub`: why it cannot be used (modules §5 “When a domain is unavailable”), absent while it can; `profile`: your name
 * and avatar in it (components §16).
 * @typedef {{ id: string, name: string, hub?: "unreachable" | "client_outdated" | "hub_outdated", profile?: import("./profile.js").Profile }} Domain
 */
/** @typedef {{ id: string, domain: string, name: string, status?: "offline" }} Machine */
/** @typedef {"online" | "offline" | "unreachable"} Connection */
/**
 * `project`: the id of the project it is a checkout of (unique sample names can serve as their own id).
 * @typedef {{ id?: string, machine: string, repo: string, branch: string, path: string, main?: boolean, uncommitted?: number, project?: string }} Worktree
 */
/** @typedef {{ project: import("./targets.js").Project, worktrees: Worktree[] }} RemovedProject */

/**
 * @typedef {object} Snapshot
 * @property {string} now        ISO time from the snapshot
 * @property {string} time_zone  IANA zone used to format times
 * @property {Domain[]} domains
 * @property {Machine[]} machines
 * @property {Worktree[]} worktrees
 * @property {Session[]} sessions
 * @property {Session[]} archived
 * @property {import("./targets.js").Project[]} [projects]  each device's imported projects, the samples' and a hub's
 *   (targets.js)
 * @property {RemovedProject[]} [removedProjects]  sample checkouts retained for reimport and archive restore
 * @property {{ machine: string, path: string, folders: { name: string, git?: boolean }[] }[]} [folders]  the samples'
 *   folders a project can be imported from, one level per entry
 */

/**
 * A session in the tree. `offline`: its machine or hub cannot be reached, so its state is unknown: it
 * counts as idle (no dot, no urgency) and its mark shows a hollow dot.
 * @typedef {{ session: Session, attention: Attention, offline?: true }} SessionNode
 */

/**
 * @typedef {object} BranchNode
 * @property {string} key
 * @property {Worktree} worktree
 * @property {SessionNode[]} sessions
 * @property {SessionNode | null} lead  the most urgent session, for the collapsed row (null when the worktree has no live sessions)
 */

/**
 * @typedef {object} GroupNode
 * @property {string} key
 * @property {string} repo
 * @property {string} [project]
 * @property {Machine} machine
 * @property {Domain} domain
 * @property {BranchNode[]} branches
 */

/** @typedef {{ groups: GroupNode[], archived: SessionNode[] }} Tree */

/**
 * @typedef {{ kind: "group", key: string, group: GroupNode }
 *   | { kind: "branch", key: string, group: GroupNode, branch: BranchNode, expanded: boolean }
 *   | { kind: "session", key: string, group: GroupNode, branch: BranchNode, node: SessionNode }
 *   | { kind: "archive", key: string, count: number, open: boolean }
 *   | { kind: "archived", key: string, node: SessionNode }} Row
 */

/** @type {readonly Attention[]} */
export const ATTENTION = ["needs_you", "error", "done", "working", "idle"];

/** @type {Record<Attention, number>} */
export const RANK = { needs_you: 0, error: 1, done: 2, working: 3, idle: 4 };

const EMPTY_RANK = 5;

/** @param {string} iso */
const ms = (iso) => Date.parse(iso);

/**
 * The agent can put the files back when it rewinds (ABP `session.rewind@1 { files }`): Claude Code
 * restores code and conversation; Codex and Antigravity rewind only the conversation.
 * @param {Agent} agent
 */
export function canRestoreFiles(agent) {
  return agent === "claude";
}

/** A queued message can join the running turn (ABP `session.steering@1`); a plain shell has no turns. @param {Agent} agent */
export function canSteer(agent) {
  return agent !== "shell";
}

/**
 * What a session can do, by its agent. The desktop renderer checks these capabilities
 * so one answer serves every screen (a shell session is the terminal face and nothing else).
 */

/** The session has a conversation: the chat face, the first message, turns to read. @param {Agent} agent */
export function hasChat(agent) {
  return agent !== "shell";
}

/** Files can ride along with a message; a terminal takes none. @param {Agent} agent */
export function canAttachFiles(agent) {
  return agent !== "shell";
}

/** The session runs under a model and a permission mode; a terminal has neither. @param {Agent} agent */
export function hasModel(agent) {
  return agent !== "shell";
}

/** A session with it starts only where it is installed; a terminal is there on every device. @param {Agent} agent */
export function needsInstall(agent) {
  return agent !== "shell";
}

/** Sending with nothing typed: a terminal opens empty, an agent needs something to work on. @param {Agent} agent */
export function canSendEmpty(agent) {
  return agent === "shell";
}

/** What is typed is a command, not a message: shown in the code font, asked for as 「运行命令」. @param {Agent} agent */
export function writesCommands(agent) {
  return agent === "shell";
}

/**
 * @param {Session} s
 * @returns {Attention}
 */
export function attentionOf(s) {
  if (s.phase === "asking") return "needs_you";
  if (s.phase === "failed") return "error";
  if (s.phase === "running" || s.backgroundCount) return "working";
  if (!s.seen_at || ms(s.since) > ms(s.seen_at)) return "done";
  return "idle";
}

/**
 * Urgency, for a collapsed branch's lead and for what opens first: lower is more urgent; ties go to
 * whoever entered that state most recently, then by id. Never used for the list's order.
 * @param {SessionNode | null} node
 * @returns {[number, number, string]}
 */
function urgencyOf(node) {
  if (!node) return [EMPTY_RANK, 0, ""];
  return [RANK[node.attention], -ms(node.session.since), node.session.id];
}

/**
 * Opening order: earlier opened first, then by id. Nothing opened (an empty worktree) goes last.
 * @param {SessionNode | null | undefined} node
 * @returns {[number, number, string]}
 */
function openedOf(node) {
  if (!node) return [1, 0, ""];
  return [0, ms(node.session.opened_at), node.session.id];
}

/**
 * @param {[number, number, string]} a
 * @param {[number, number, string]} b
 */
function compareKeys(a, b) {
  return a[0] - b[0] || a[1] - b[1] || (a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : 0);
}

/**
 * @param {Session} s
 * @param {boolean} [offline]
 * @returns {SessionNode}
 */
const node = (s, offline = false) => (offline ? { session: s, attention: "idle", offline: true } : { session: s, attention: attentionOf(s) });

/** @typedef {{ machine: string, repo: string, project?: string | undefined } | { machine: string, name: string, id?: string }} ProjectPlace */

/** A checkout or its imported project. Only sample projects without an id use the name. @param {ProjectPlace} place */
export const groupKey = (place) => `${place.machine}/${"repo" in place ? (place.project ?? place.repo) : (place.id ?? place.name)}`;

/** The row key used for folding, dragging and revealing a project. @param {ProjectPlace | GroupNode} place */
export const groupRowKey = (place) => `g:${"key" in place ? place.key : groupKey(place)}`;

/** @param {{machine: string, repo: string, project?: string, branch: string}} place */
export const branchKey = (place) => `${groupKey(place)}/${place.branch}`;

/** @param {{machine: string, repo: string, project?: string, branch: string}} place */
const checkout = ({ machine, repo, project, branch }) => ({ machine, repo, branch, ...(project !== undefined ? { project } : {}), path: "" });

/** @param {Snapshot} snap */
export function isMultiDomain(snap) {
  return snap.domains.length > 1;
}

/**
 * Builds the tree in device and project order.
 * @param {Snapshot} snap
 * @param {{ domain?: string | null }} [opts]  only this domain's machines (null = all)
 * @returns {Tree}
 */
export function buildTree(snap, opts = {}) {
  const domain = opts.domain ?? null;
  const machines = new Map(snap.machines.map((m) => [m.id, m]));
  const domains = new Map(snap.domains.map((d) => [d.id, d]));
  /** @param {string} id */
  const inScope = (id) => {
    const m = machines.get(id);
    return !!m && (domain === null || m.domain === domain);
  };

  /** @type {Map<string, GroupNode>} */
  const groups = new Map();
  /** @type {Map<string, BranchNode>} */
  const branches = new Map();

  /** @type {Map<string, GroupNode[]>} */
  const byDevice = new Map();
  /** @param {string} device @param {string} repo @param {string} [project] */
  const ensureGroup = (device, repo, project) => {
    const key = groupKey({ machine: device, repo, project });
    const known = groups.get(key);
    if (known) return known;
    const machine = /** @type {Machine} */ (machines.get(device));
    const dom = domains.get(machine.domain) ?? { id: machine.domain, name: machine.domain };
    /** @type {GroupNode} */
    const group = { key, repo, ...(project !== undefined ? { project } : {}), machine, domain: dom, branches: [] };
    groups.set(key, group);
    const deviceGroups = byDevice.get(device);
    if (deviceGroups) deviceGroups.push(group);
    else byDevice.set(device, [group]);
    return group;
  };
  for (const p of snap.projects ?? []) if (inScope(p.machine)) ensureGroup(p.machine, p.name, p.id);

  /** @param {Worktree} wt */
  const ensureBranch = (wt) => {
    const group = ensureGroup(wt.machine, wt.repo, wt.project);
    const bk = branchKey(wt);
    let branch = branches.get(bk);
    if (!branch) {
      branch = { key: bk, worktree: wt, sessions: [], lead: null };
      branches.set(bk, branch);
      group.branches.push(branch);
    }
    return branch;
  };

  for (const wt of snap.worktrees) if (inScope(wt.machine)) ensureBranch(wt);
  for (const s of snap.sessions) {
    if (!inScope(s.machine)) continue;
    const bk = branchKey(s);
    const branch = branches.get(bk) ?? ensureBranch(checkout(s));
    branch.sessions.push(node(s, connectionOf(snap, s.machine) !== "online"));
  }

  for (const b of branches.values()) {
    b.sessions.sort((x, y) => compareKeys(openedOf(x), openedOf(y)));
    b.lead = b.sessions.reduce((/** @type {SessionNode | null} */ best, s) => (best === null || compareKeys(urgencyOf(s), urgencyOf(best)) < 0 ? s : best), null);
  }
  for (const g of groups.values()) {
    g.branches = g.branches.filter((b) => b.sessions.length > 0);
    g.branches.sort((x, y) => compareKeys(openedOf(x.sessions[0]), openedOf(y.sessions[0])) || x.worktree.branch.localeCompare(y.worktree.branch));
  }
  const ordered = [...byDevice.values()].flat();

  const archived = snap.archived
    .filter((s) => inScope(s.machine))
    .map((s) => node(s))
    .sort((x, y) => ms(y.session.closed_at ?? y.session.since) - ms(x.session.closed_at ?? x.session.since));

  return { groups: ordered, archived };
}

/**
 * The session that most needs you (what the detail area opens when nothing is chosen), or null.
 * @param {Snapshot} snap
 * @returns {Session | null}
 */
export function mostUrgent(snap) {
  const nodes = snap.sessions.map((s) => node(s, connectionOf(snap, s.machine) !== "online"));
  nodes.sort((x, y) => compareKeys(urgencyOf(x), urgencyOf(y)));
  return nodes[0]?.session ?? null;
}

/**
 * Search: matches session title, repo, branch and machine name. The result keeps the tree shape;
 * a repo or machine hit keeps the whole group, a branch hit keeps the whole branch.
 * @param {Tree} tree
 * @param {string} query
 * @returns {Tree}
 */
export function filterTree(tree, query) {
  const q = query.trim().toLocaleLowerCase();
  if (!q) return tree;
  /** @param {string} text */
  const hit = (text) => text.toLocaleLowerCase().includes(q);
  /** @type {GroupNode[]} */
  const groups = [];
  for (const g of tree.groups) {
    const groupHit = hit(g.repo) || hit(g.machine.name);
    /** @type {BranchNode[]} */
    const branches = [];
    for (const b of g.branches) {
      const branchHit = groupHit || hit(b.worktree.branch);
      const sessions = branchHit ? b.sessions : b.sessions.filter((s) => hit(s.session.title));
      if (branchHit || sessions.length > 0) branches.push({ ...b, sessions, lead: b.lead });
    }
    if (groupHit || branches.length > 0) groups.push({ ...g, branches });
  }
  const machineName = new Map(tree.groups.map((g) => [g.machine.id, g.machine.name]));
  const archived = tree.archived.filter(({ session: s }) => hit(s.title) || hit(s.repo) || hit(s.branch) || hit(machineName.get(s.machine) ?? ""));
  return { groups, archived };
}

/**
 * A branch starts expanded when something in it is not idle. Going out of reach does not fold it:
 * the sessions' last known states count.
 * @param {BranchNode} b
 */
export function defaultExpanded(b) {
  return b.sessions.some((s) => attentionOf(s.session) !== "idle");
}

/**
 * Flattens the tree into the rows the list shows.
 * @param {Tree} tree
 * @param {{ expanded: Record<string, boolean>, archiveOpen: boolean, searching: boolean }} state
 *   expanded holds only the user's choices; branches without one use `defaultExpanded`.
 * @returns {Row[]}
 */
export function visibleRows(tree, state) {
  /** @type {Row[]} */
  const rows = [];
  for (const g of tree.groups) {
    const key = groupRowKey(g);
    rows.push({ kind: "group", key, group: g });
    if (!state.searching && state.expanded[key] === false) continue;
    for (const b of g.branches) {
      // A plain directory has no branches: its sessions sit right under the project (components §1).
      if (b.worktree.branch === "") {
        for (const s of b.sessions) rows.push({ kind: "session", key: `s:${s.session.id}`, group: g, branch: b, node: s });
        continue;
      }
      const expanded = b.sessions.length > 0 && (state.searching || (state.expanded[b.key] ?? defaultExpanded(b)));
      rows.push({ kind: "branch", key: `b:${b.key}`, group: g, branch: b, expanded });
      if (expanded) for (const s of b.sessions) rows.push({ kind: "session", key: `s:${s.session.id}`, group: g, branch: b, node: s });
    }
  }
  if (tree.archived.length > 0) {
    const open = state.searching || state.archiveOpen;
    rows.push({ kind: "archive", key: "archive", count: tree.archived.length, open });
    if (open) for (const s of tree.archived) rows.push({ kind: "archived", key: `a:${s.session.id}`, node: s });
  }
  return rows;
}

// ---------------------------------------------------------------------------------------------
// Simulated hub events and actions. Each returns a new snapshot and moves the clock 1 s forward,
// so a session that changes state is the most recent one in its state (that decides urgency ties,
// never the list's order).

/**
 * @param {Snapshot} snap
 * @returns {string}
 */
const nextNow = (snap) => new Date(ms(snap.now) + 1000).toISOString();

/**
 * @param {Snapshot} snap
 * @param {string} id
 * @param {(s: Session, now: string) => Session} fn
 * @returns {Snapshot}
 */
function updateSession(snap, id, fn) {
  const now = nextNow(snap);
  return { ...snap, now, sessions: snap.sessions.map((s) => (s.id === id ? fn(s, now) : s)) };
}

/**
 * How long the sample's agent takes to stop once interrupted (flows §4, events.md E5), in ms: the page reads
 * 「正在中断」 that long before the result.
 */
export const SAMPLE_STOP_MS = 1200;

/** @type {readonly InterruptResult[]} the dev panel's choices, in its order */
export const INTERRUPT_RESULTS = ["interrupted", "unknown", "hold"];

/**
 * A turn an interrupt ended (flows §4, events.md E5): what the agent had written so far stays, with the line
 * that says how it ended.
 * @template {{ live?: boolean, stream?: string, reply?: unknown[], stopped?: "interrupted" | "unconfirmed" }} T
 * @param {T} turn @param {"interrupted" | "unconfirmed"} how
 * @returns {T}
 */
export function stoppedTurn(turn, how) {
  const { live: _live, stream, ...rest } = turn;
  return /** @type {T} */ (/** @type {unknown} */ ({ ...rest, ...(stream ? { reply: [...(turn.reply ?? []), { md: stream }] } : {}), stopped: how }));
}

/**
 * A hub event: the session moved to another phase (asked something, failed, started, finished).
 * @param {Snapshot} snap
 * @param {string} id
 * @param {Phase} phase
 */
export function setPhase(snap, id, phase) {
  return updateSession(snap, id, (s, now) => ({ ...s, phase, since: now }));
}

/**
 * The user opened the session: done, not viewed becomes idle.
 * @param {Snapshot} snap
 * @param {string} id
 */
export function markSeen(snap, id) {
  return updateSession(snap, id, (s, now) => ({ ...s, seen_at: now }));
}

/**
 * @param {Snapshot} snap
 * @param {string} id
 * @param {string} title
 */
export function renameSession(snap, id, title) {
  return updateSession(snap, id, (s) => ({ ...s, title }));
}

/**
 * Closing ends the process and moves the session to the archive.
 * @param {Snapshot} snap
 * @param {string} id
 * @returns {Snapshot}
 */
export function closeSession(snap, id) {
  const now = nextNow(snap);
  const s = snap.sessions.find((x) => x.id === id);
  if (!s) return snap;
  return { ...snap, now, sessions: snap.sessions.filter((x) => x.id !== id), archived: [{ ...s, phase: "stopped", closed_at: now }, ...snap.archived] };
}

/**
 * What restoring an archived session needs (components §1 “Archive”): nothing; a fresh checkout of its
 * branch, done on the way (its worktree was deleted, the branch is still there); or a place chosen by
 * the user (the branch is gone too). Null when there is no such archived session.
 * @param {Snapshot} snap
 * @param {string} id
 * @returns {"ready" | "checkout" | "location" | null}
 */
export function restoreNeeds(snap, id) {
  const s = snap.archived.find((x) => x.id === id);
  if (!s) return null;
  if (snap.worktrees.some((w) => branchKey(w) === branchKey(s))) return "ready";
  return s.branch_gone ? "location" : "checkout";
}

/**
 * Restoring brings an archived session back as idle, at its old place (it keeps its opening time).
 * A deleted worktree is checked out again at its old path. With the branch gone, `branch` says where
 * it goes: the repo's main checkout (its branch name) or a new branch of that name.
 * @param {Snapshot} snap
 * @param {string} id
 * @param {{ branch?: string }} [opts]
 * @returns {Snapshot}
 */
export function restoreSession(snap, id, opts = {}) {
  const now = nextNow(snap);
  const s = snap.archived.find((x) => x.id === id);
  if (!s) return snap;
  if (s.branch_gone && !opts.branch) return snap;
  const { closed_at: _closed, branch_gone: _gone, ...rest } = s;
  const branch = opts.branch ?? s.branch;
  const restored = { ...rest, branch, phase: /** @type {Phase} */ ("stopped"), since: now, seen_at: now };
  const hasWorktree = snap.worktrees.some((w) => branchKey(w) === branchKey(restored));
  const path = `~/code/${s.repo}.worktrees/${branch.replace(/\//g, "-")}`;
  const worktrees = hasWorktree ? snap.worktrees : [...snap.worktrees, { ...checkout(restored), path }];
  return { ...snap, now, worktrees, archived: snap.archived.filter((x) => x.id !== id), sessions: [...snap.sessions, restored] };
}

/**
 * Whether a machine can be reached: its domain's hub first, then the machine. When it cannot, its
 * sessions' states are unknown (a hollow dot) and nothing can be sent to them.
 * @param {Snapshot} snap
 * @param {string} machineId
 * @returns {Connection}
 */
export function connectionOf(snap, machineId) {
  const m = snap.machines.find((x) => x.id === machineId);
  if (!m) return "offline";
  if (snap.domains.find((d) => d.id === m.domain)?.hub) return "unreachable";
  return m.status === "offline" ? "offline" : "online";
}

/**
 * The dev panel's connection scenarios: as sampled, one machine offline, or one domain's hub out of
 * reach. The machine is the one with the most sessions waiting on you; the hub is that machine's.
 * @param {Snapshot} snap
 * @param {"sample" | "machine" | "hub"} which
 * @param {string} machineId
 * @returns {Snapshot}
 */
export function withConnection(snap, which, machineId) {
  const m = snap.machines.find((x) => x.id === machineId);
  if (!m || which === "sample") return snap;
  if (which === "machine") return { ...snap, machines: snap.machines.map((x) => (x.id === machineId ? { ...x, status: "offline" } : x)) };
  return { ...snap, domains: snap.domains.map((d) => (d.id === m.domain ? { ...d, hub: "unreachable" } : d)) };
}

/**
 * A session started from the new-session page: it is working on its first message and already
 * seen. A branch the snapshot has not met yet gets its worktree.
 * @param {Snapshot} snap
 * @param {{ id: string, machine: string, repo: string, project?: string, branch: string, agent: Agent, title: string, task?: string }} init
 * @returns {Snapshot}
 */
export function createSession(snap, init) {
  const now = nextNow(snap);
  const hasWorktree = snap.worktrees.some((w) => branchKey(w) === branchKey(init));
  const worktrees = hasWorktree ? snap.worktrees : [...snap.worktrees, checkout(init)];
  /** @type {Session} */
  const session = { ...init, phase: "running", since: now, seen_at: now, opened_at: now };
  return { ...snap, now, worktrees, sessions: [...snap.sessions, session] };
}
