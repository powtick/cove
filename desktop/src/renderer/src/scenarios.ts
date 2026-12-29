import { firstTopic } from "./panes";
import { attentionOf, conversationsOf, currentDomain, type Dataset, type Lang, loadSnapshot, markSeen, mostUrgent, onlyDomain, type Snapshot, withConnection } from "./shared";
import { ACCENTS, type ConnectionScenario, type Fresh, type State, WIDTHS, type Width } from "./state";

/*
 * Where the window starts from: what the preview's query string asks for, the sample snapshot the
 * dev panel's connection scenarios are laid on top of, and the state a change of sample goes back to.
 */

export function initial(): Pick<State, "host" | "width" | "theme" | "lang" | "marks" | "popup" | "accent" | "dataset" | "first" | "connection" | "module"> {
  const q = new URLSearchParams(location.search);
  const pick = <T extends string>(key: string, options: readonly T[], fallback: T): T => {
    const v = q.get(key);
    return options.includes(v as T) ? (v as T) : fallback;
  };
  const width = Number(q.get("width"));
  return {
    host: pick("host", ["electron", "browser"], "electron"),
    width: (WIDTHS as readonly unknown[]).includes(width) ? (width as Width) : "auto",
    theme: pick("theme", ["dark", "light"], "dark"),
    lang: pick("lang", ["zh", "en"], "zh"),
    marks: pick("marks", ["brand", "mono"], "brand"),
    popup: pick("popup", ["solid", "blur"], "blur"),
    accent: pick("accent", ACCENTS, "system"),
    dataset: pick("data", ["demo", "topics", "worst", "empty"], "demo"),
    first: q.get("first") === "1",
    connection: pick("conn", ["sample", "machine", "hub", "restart"], "sample"),
    module: pick("module", ["sessions", "topics", "inbox", "tasks", "plugins", "devices", "settings"], "sessions"),
  };
}

/**
 * Where the App starts before its hub data is read: nothing open, an empty snapshot in the local time zone.
 * The data comes in from data/screens.ts.
 */
export function liveState(lang: Lang): Fresh {
  const snap: Snapshot = { now: new Date().toISOString(), time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone, domains: [], machines: [], worktrees: [], sessions: [], archived: [] };
  return {
    dataset: "empty",
    lang,
    snap,
    expanded: {},
    archiveOpen: false,
    query: "",
    cursor: null,
    detail: { kind: "empty" },
    topicPage: { kind: "none" },
    topicViews: {},
    inboxPane: null,
    page: "list",
    listOffset: 0,
    renaming: null,
    removals: {},
    closing: {},
    readers: {},
    receipts: {},
    trail: [],
    retraced: null,
    backTo: null,
    connection: "sample",
    domain: null,
    drawer: null,
    task: null,
  };
}

/** The machine the connection scenarios take down: the one with the most sessions waiting on you. */
function scenarioMachine(snap: Snapshot): string {
  const count = new Map<string, number>();
  for (const s of snap.sessions) if (attentionOf(s) === "needs_you") count.set(s.machine, (count.get(s.machine) ?? 0) + 1);
  return [...count.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? snap.machines[0]?.id ?? "";
}

/** Restrict a snapshot to its first N domains (for `?domains=1` single-domain preview). */
function limitDomains(snap: Snapshot, count: number | null): Snapshot {
  if (count === null || snap.domains.length <= count) return snap;
  const domains = snap.domains.slice(0, count);
  const keepDomains = new Set(domains.map((d) => d.id));
  const machines = snap.machines.filter((m) => keepDomains.has(m.domain));
  const keepMachines = new Set(machines.map((m) => m.id));
  return {
    ...snap,
    domains,
    machines,
    worktrees: snap.worktrees.filter((w) => keepMachines.has(w.machine)),
    sessions: snap.sessions.filter((s) => keepMachines.has(s.machine)),
    archived: snap.archived.filter((s) => keepMachines.has(s.machine)),
    ...(snap.topics ? { topics: snap.topics.filter((topic) => keepDomains.has(topic.domain)) } : {}),
  };
}

const DOMAIN_LIMIT = new URLSearchParams(location.search).get("domains") === "1" ? 1 : null;
/** `?domain=lab`: the domain the preview opens in (else the first one joined). */
const DOMAIN_QUERY = new URLSearchParams(location.search).get("domain");

/**
 * The snapshot with the dev panel's connection scenario applied on top of the sampled statuses: a
 * machine's and a domain's hub (out of reach, or a version this App cannot use) as the sample has them.
 */
export function connected(snap: Snapshot, dataset: Dataset, lang: Lang, which: ConnectionScenario): Snapshot {
  const base = limitDomains(loadSnapshot(dataset, lang), DOMAIN_LIMIT);
  const status = new Map(base.machines.map((m) => [m.id, m.status]));
  const hubs = new Map(base.domains.map((d) => [d.id, d.hub]));
  const limited = limitDomains(snap, DOMAIN_LIMIT);
  const clean: Snapshot = {
    ...limited,
    machines: limited.machines.map(({ status: _s, ...m }) => (status.get(m.id) ? { ...m, status: "offline" as const } : m)),
    domains: limited.domains.map(({ hub: _h, ...d }) => {
      const hub = hubs.get(d.id);
      return hub ? { ...d, hub } : d;
    }),
  };
  return withConnection(clean, which === "restart" ? "hub" : which, scenarioMachine(clean));
}

export const machineOf = (snap: Snapshot, id: string): string => [...snap.sessions, ...snap.archived].find((s) => s.id === id)?.machine ?? "";

/**
 * The state a fresh sample starts in: the snapshot, and everything that points into it (what is
 * open, the cursor, the branches, the reader). Opens in the first domain joined (or `?domain=`), on
 * its session that most needs you; with nothing to open, the new-session page.
 */
export function freshState(dataset: Dataset, lang: Lang, connection: ConnectionScenario): Fresh {
  let snap = connected(loadSnapshot(dataset, lang), dataset, lang, connection);
  const domain = currentDomain(snap, DOMAIN_QUERY);
  const top = mostUrgent(conversationsOf(domain ? onlyDomain(snap, domain) : snap));
  if (top) snap = markSeen(snap, top.id);
  return {
    dataset,
    lang,
    snap,
    expanded: {},
    archiveOpen: false,
    query: "",
    cursor: top ? `s:${top.id}` : null,
    detail: top ? { kind: "session", id: top.id, face: "chat" } : { kind: "empty" },
    topicPage: firstTopic(snap, null, null),
    topicViews: {},
    inboxPane: null,
    page: "list",
    listOffset: 0,
    renaming: null,
    removals: {},
    closing: {},
    readers: {},
    receipts: {},
    trail: [],
    retraced: null,
    backTo: null,
    connection,
    domain,
    drawer: null,
    task: null,
  };
}
