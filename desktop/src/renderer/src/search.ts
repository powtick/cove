import { branchKey, groupKey, hasChat, listedSnapshot, onlyDomain, type Session, type Snapshot } from "./shared";

/**
 * What the hubs found for a search: `searched` the domains that answered it, `ids` the scoped ids of their hits
 * (`_cove/session/list`, active and archived).
 */
export interface SearchHits {
  readonly searched: ReadonlySet<string>;
  readonly ids: ReadonlySet<string>;
  /** The domain a session id belongs to, when the id says (the App scopes every id by its hub). */
  readonly domainOf?: (id: string) => string | undefined;
}

/**
 * The snapshot a search lists (components §3): sessions from every joined domain. A domain that
 * answered contributes its hits; one that did not (out of reach, still connecting, its query failed) searches what is
 * cached by the same fields, session title, repository, branch, device and domain name. A domain or device whose name
 * matches keeps all its sessions; a repository keeps its row when its name matches or a hit is in it. Only the
 * primary checkouts of kept repositories stay. An unnamed terminal’s localized title is known only to the client.
 */
export function searchSnapshot(snap: Snapshot, query: string, hits: SearchHits, terminalTitle?: string): Snapshot {
  const needle = query.trim().toLocaleLowerCase();
  const hit = (text: string | undefined) => !!text && text.toLocaleLowerCase().includes(needle);
  const domainName = new Map(snap.domains.map((d) => [d.id, d.name]));
  const machines = new Map(snap.machines.map((m) => [m.id, m]));
  const domainOf = (machine: string) => machines.get(machine)?.domain ?? "";
  const placeHit = (machine: string) => hit(machines.get(machine)?.name) || hit(domainName.get(domainOf(machine)));
  const kept = (s: Session) => {
    if (placeHit(s.machine) || (s.home_topic && hit(s.repo)) || (!s.title && !hasChat(s.agent) && hit(terminalTitle))) return true;
    if (hits.searched.has(hits.domainOf?.(s.id) ?? domainOf(s.machine))) return hits.ids.has(s.id);
    return hit(s.title) || hit(s.repo) || hit(s.branch);
  };
  const sessions = listedSnapshot(snap).sessions.filter(kept);
  const archived = snap.archived.filter(kept);
  const hitBranches = new Set(sessions.map(branchKey));
  const hitProjects = new Set(sessions.map(groupKey));
  const projects = snap.projects?.filter((p) => hitProjects.has(groupKey(p)) || hit(p.name) || placeHit(p.machine)) ?? [];
  const keptProjects = new Set([...hitProjects, ...projects.map(groupKey)]);
  const worktrees = snap.worktrees.filter((w) => hitBranches.has(branchKey(w)) || (w.main && keptProjects.has(groupKey(w))));
  return { ...snap, projects, worktrees, sessions, archived };
}

/** How many sessions a search found in one domain. */
export interface DomainHits {
  readonly id: string;
  readonly name: string;
  readonly count: number;
}

/** What a search found in the domains the filter hides, in the order they were joined; a domain with no hit is left out. */
export function hitsElsewhere(found: Snapshot, scope: string, domainOf?: (machine: string) => string | undefined): readonly DomainHits[] {
  return found.domains.flatMap(({ id, name }) => {
    if (id === scope) return [];
    const { sessions, archived } = onlyDomain(found, id, domainOf);
    const count = sessions.length + archived.length;
    return count > 0 ? [{ id, name, count }] : [];
  });
}
