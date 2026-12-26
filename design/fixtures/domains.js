// @ts-check
// Domains (modules §1 “Domains”): the one the window works in, whether a domain can be used, which domain a session
// belongs to, and a snapshot as one domain sees it. The desktop renderer and tests use these pure functions over a
// snapshot. Nothing here reads the clock.

/** @typedef {import("./attention.js").Snapshot} Snapshot */
/** @typedef {import("./attention.js").Domain} Domain */
/**
 * What the sample's hub answers a pairing with (the dev panel's 「配对结果」, `?pair=`): it connects, or the
 * version page it turns into (modules §5: this App too old, the hub too old).
 * @typedef {"ok" | "client_outdated" | "hub_outdated"} PairOutcome
 */

/** @type {readonly PairOutcome[]} the dev panel's pairing answers, in its order */
export const PAIR_OUTCOMES = ["ok", "client_outdated", "hub_outdated"];

/**
 * The domain the window works in: the one it was in, while it is still there; else the first one joined; null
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
 * The domain every page is narrowed to (modules §1 “Domain filter”), or null for all of them. The choice counts only
 * while its domain is joined beside another one: with one domain there is nothing to filter.
 * @param {readonly Domain[]} domains
 * @param {string | null | undefined} chosen
 * @returns {string | null}
 */
export function scopeOf(domains, chosen) {
  return chosen && domains.length > 1 && domains.some((d) => d.id === chosen) ? chosen : null;
}

/**
 * The domains the pages list under a filter, in the order they were joined.
 * @template {Domain} T
 * @param {readonly T[]} domains
 * @param {string | null | undefined} chosen
 * @returns {readonly T[]}
 */
export function shownDomains(domains, chosen) {
  const only = scopeOf(domains, chosen);
  return only === null ? domains : domains.filter((d) => d.id === only);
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
 * page's devices, the first session to open in a domain, the list under the domain filter). `domainOf` names the domain
 * of a device that is no longer there: its archived sessions stay with the domain they ran in.
 * @param {Snapshot} snap
 * @param {string} id
 * @param {(machine: string) => string | undefined} [domainOf]
 * @returns {Snapshot}
 */
export function onlyDomain(snap, id, domainOf) {
  const machines = snap.machines.filter((m) => m.domain === id);
  const keep = new Set(machines.map((m) => m.id));
  /** @param {{ machine: string }} x */
  const here = (x) => keep.has(x.machine) || domainOf?.(x.machine) === id;
  return {
    ...snap,
    machines,
    worktrees: snap.worktrees.filter(here),
    sessions: snap.sessions.filter(here),
    archived: snap.archived.filter(here),
    ...(snap.projects ? { projects: snap.projects.filter(here) } : {}),
  };
}
