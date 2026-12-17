// @ts-check
// One domain at a time (modules §1 “Domain”, components §3): which domain is current, what each domain's dot
// is in the switcher, and the dot on the switcher itself. The desktop renderer and tests use these
// pure functions over a snapshot. Nothing here reads the clock.

import { attentionOf, connectionOf } from "./attention.js";

/** @typedef {import("./attention.js").Snapshot} Snapshot */
/** @typedef {import("./attention.js").Domain} Domain */
/** @typedef {"needs_you" | "error"} Urgent */
/** @typedef {Urgent | "offline"} DomainDot */
/**
 * What the sample's hub answers a pairing with (the dev panel's 「配对结果」, `?pair=`): it connects, or the
 * version page it turns into (modules §5: this App too old, the hub too old).
 * @typedef {"ok" | "client_outdated" | "hub_outdated"} PairOutcome
 */

/**
 * The first character the domain mark shows: one CJK character, or a Latin letter in upper case.
 * Leading spaces and punctuation are skipped; an empty name gives "?".
 * @param {string} name
 * @returns {string}
 */
export function initialOf(name) {
  for (const ch of name.trim()) {
    if (/[\p{L}\p{N}]/u.test(ch)) return ch.toLocaleUpperCase();
  }
  return "?";
}

/** @type {readonly PairOutcome[]} the dev panel's pairing answers, in its order */
export const PAIR_OUTCOMES = ["ok", "client_outdated", "hub_outdated"];

/**
 * The domain the client shows: the one chosen, while it is still there; else the first one joined; null
 * with no domain at all (first launch).
 * @param {Snapshot} snap
 * @param {string | null | undefined} chosen
 * @returns {string | null}
 */
export function currentDomain(snap, chosen) {
  if (chosen && snap.domains.some((d) => d.id === chosen)) return chosen;
  return snap.domains[0]?.id ?? null;
}

/**
 * The n-th domain in the switcher (1-based, the order they were joined): ⌃⌘1–⌃⌘9.
 * @param {Snapshot} snap
 * @param {number} n
 * @returns {string | null}
 */
export function domainAt(snap, n) {
  return snap.domains[n - 1]?.id ?? null;
}

/**
 * Whether a domain can be used: its hub is reachable and speaks this App's version
 * (modules §5 “When a domain is unavailable”: 无法连接, 需要更新 App, 中枢需要更新).
 * @param {Snapshot} snap
 * @param {string} id
 * @returns {boolean}
 */
export function isUsable(snap, id) {
  return !snap.domains.find((d) => d.id === id)?.hub;
}

/**
 * The domain a session (live or archived) belongs to, through its machine.
 * @param {Snapshot} snap
 * @param {string} sessionId
 * @returns {string | null}
 */
export function domainOfSession(snap, sessionId) {
  const s = snap.sessions.find((x) => x.id === sessionId) ?? snap.archived.find((x) => x.id === sessionId);
  if (!s) return null;
  return snap.machines.find((m) => m.id === s.machine)?.domain ?? null;
}

/**
 * The snapshot as one domain sees it: only its machines, their worktrees, sessions and projects (the new-session
 * page's devices, the first session to open in a domain).
 * @param {Snapshot} snap
 * @param {string} id
 * @returns {Snapshot}
 */
export function onlyDomain(snap, id) {
  const machines = snap.machines.filter((m) => m.domain === id);
  const keep = new Set(machines.map((m) => m.id));
  return {
    ...snap,
    machines,
    worktrees: snap.worktrees.filter((w) => keep.has(w.machine)),
    sessions: snap.sessions.filter((s) => keep.has(s.machine)),
    archived: snap.archived.filter((s) => keep.has(s.machine)),
    ...(snap.projects ? { projects: snap.projects.filter((p) => keep.has(p.machine)) } : {}),
  };
}

/**
 * The most urgent session state in a domain worth a dot: needs you before error; sessions whose machine
 * cannot be reached do not count (their state is unknown).
 * @param {Snapshot} snap
 * @param {string} id
 * @returns {Urgent | null}
 */
export function sessionsDot(snap, id) {
  const machines = new Set(snap.machines.filter((m) => m.domain === id).map((m) => m.id));
  /** @type {Urgent | null} */
  let best = null;
  for (const s of snap.sessions) {
    if (!machines.has(s.machine) || connectionOf(snap, s.machine) !== "online") continue;
    const a = attentionOf(s);
    if (a === "needs_you") return a;
    if (a === "error") best = a;
  }
  return best;
}

/**
 * A domain's dot in the switcher menu: hollow while it cannot be used; else the most urgent of the dots its
 * rail would show (amber sessions waiting on you; red sessions in error, or `red`: a task's failure nobody
 * has seen, or a device error in that domain); else none.
 * @param {Snapshot} snap
 * @param {string} id
 * @param {boolean} [red]
 * @returns {DomainDot | null}
 */
export function domainDot(snap, id, red = false) {
  if (!isUsable(snap, id)) return "offline";
  const s = sessionsDot(snap, id);
  if (s === "needs_you") return s;
  return s === "error" || red ? "error" : null;
}

/**
 * The dot on the switcher itself (the rail's domain mark, the phone's large title): the most urgent of the
 * other domains, amber before red; a domain that cannot be used shows only in the menu.
 * @param {Snapshot} snap
 * @param {string | null} current
 * @param {ReadonlySet<string>} [red] domains with a red dot from outside the sessions (tasks, devices)
 * @returns {Urgent | null}
 */
export function othersDot(snap, current, red = new Set()) {
  /** @type {Urgent | null} */
  let best = null;
  for (const d of snap.domains) {
    if (d.id === current) continue;
    const dot = domainDot(snap, d.id, red.has(d.id));
    if (dot === "needs_you") return dot;
    if (dot === "error") best = dot;
  }
  return best;
}
