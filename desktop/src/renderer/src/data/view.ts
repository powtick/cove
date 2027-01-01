// The domains as the screens draw them: the hub data (hub.ts) in the shapes the window's screens were built
// on (design/fixtures: `Snapshot` for the session tree and pages, the settings sample for the device module). Pure:
// the time comes in. Ids of devices and sessions are scoped by hub id, so two domains never collide.

import type { SessionState } from "@agent-bridge/protocol";
import {
  type CoveSession,
  type CoveWorkspace,
  compareWorkspaceOrder,
  type Device,
  type Domain,
  type Resources,
  SETTING_DEFAULTS,
  type SessionTopic,
  SHARED_CONSTANTS,
  sessionName,
  shellSession,
  type Worktree,
} from "@cove/backend/ops";
import { AGENTS, agentOf } from "../../../shared/agents";
import { displayNameFor, type Phase, type Project, type Session, type SettingsData, type Snapshot, type Target, type Topic } from "../shared";
import type { DomainEntry, HubData } from "./hub";
import { domainNoticeOf } from "./settings-ops";

const SCOPE = "/";

/** A device's or session's id as the screens key it: unique across domains. */
export const scoped = (hubId: string, id: string): string => `${hubId}${SCOPE}${id}`;

/** The hub id and the hub's own id of a scoped key; null for a key that is not scoped (the samples' ids). */
export function unscoped(key: string): { hub: string; id: string } | null {
  const at = key.indexOf(SCOPE);
  return at > 0 ? { hub: key.slice(0, at), id: key.slice(at + 1) } : null;
}

/** The screens' phase of an ABP state (design/usecases/session-status.json): waiting wins, then an error. */
export function phaseOf(state: SessionState): Phase {
  if (state.startup_blocked || state.activity === "waiting") return "asking";
  if (state.error) return "failed";
  return state.activity === "working" ? "running" : "stopped";
}

/** What the screens call a project: its repository's name, else its directory's. */
export const projectName = (ws: CoveWorkspace): string => ws.repo?.name ?? ws.name;

/** The branch the screens know a checkout by: its own, else (detached) its directory's name. */
export const branchName = (wt: Worktree, platform?: string): string => wt.branch ?? displayNameFor(platform, wt.path);

/** The repository and branch a session runs in, by the workspace that holds its worktree (and that project's id). */
function placeOf(
  hubId: string,
  session: CoveSession,
  workspaces: readonly CoveWorkspace[],
  platform?: string,
  topics?: DomainEntry["data"]["topics"],
): { home_topic?: string; repo: string; branch: string; project?: string } {
  const wt = session.worktree;
  const ws = wt ? workspaces.find((w) => w.worktrees.some((x) => x.id === wt.id)) : workspaces.find((w) => w.id === session.summary.workspace?.id && w.device === session.device);
  const home = session.home_topic ?? ws?.home_topic;
  if (home) {
    const repo = topics?.[home]?.name ?? session.home_name ?? ws?.home_name ?? ws?.name ?? session.summary.workspace?.name ?? home;
    return { home_topic: scoped(hubId, home), repo, branch: "", project: ws?.id ?? session.summary.workspace?.id ?? home };
  }
  const tree = ws?.worktrees.find((x) => x.id === wt?.id);
  const repo = ws ? projectName(ws) : (session.summary.workspace?.repo?.name ?? session.summary.workspace?.name ?? displayNameFor(platform, wt?.path ?? ""));
  const branch = ws?.kind === "dir" ? "" : (tree?.branch ?? wt?.branch ?? session.summary.workspace?.branch ?? displayNameFor(platform, wt?.path ?? ""));
  return { repo, branch, ...(ws ? { project: ws.id } : {}) };
}

export function sessionOf(hubId: string, session: CoveSession, workspaces: readonly CoveWorkspace[], platform?: string, topics?: DomainEntry["data"]["topics"]): Session {
  const { summary } = session;
  const title = summary.title?.trim();
  const shell = shellSession(summary.ext);
  const background = session.archived_at ? undefined : session.background;
  const phase = background?.status === "waiting" ? "asking" : phaseOf(summary.state);
  // Done, not viewed: activity after `seen_at` (session-status.json); in the other states, since the state began.
  const since = phase === "stopped" ? (summary.last_activity_at ?? summary.state.since) : summary.state.since;
  return {
    id: scoped(hubId, summary.id),
    ...(shell && { shell_session: scoped(hubId, shell) }),
    machine: scoped(hubId, session.device),
    ...placeOf(hubId, session, workspaces, platform, topics),
    agent: agentOf(summary.agent.id),
    // A session another session's agent created often has no title yet: the name it was given (`cove create --name`) stands in.
    title: title || sessionName(summary.ext) || "",
    ...(title && summary.title_source && { title_source: summary.title_source }),
    phase,
    ...(background && { backgroundCount: background.count }),
    since,
    opened_at: session.opened_at,
    ...(session.seen_at ? { seen_at: session.seen_at } : {}),
    ...(session.archived_at ? { closed_at: session.archived_at } : {}),
    ...(session.origin ? { task: scoped(hubId, session.origin.task) } : {}),
    ...(session.branch_gone ? { branch_gone: true } : {}),
    ...(session.topic === undefined ? {} : { topic: scoped(hubId, session.topic) }),
    ...(session.created_by.kind === "agent" ? { by: scoped(hubId, session.created_by.session) } : {}),
    ...(session.replaced_by === undefined ? {} : { replaced_by: scoped(hubId, session.replaced_by) }),
  };
}

/** Topic data can predate the latest hello. Only the advertised limit identifies support. */
export function topicRepoLimits(entry: DomainEntry) {
  const limits = entry.hello?.constants;
  if (limits?.topic_repos_max === undefined) return;
  return { max: limits.topic_repos_max, noteMax: limits.topic_repo_note_max_chars ?? SHARED_CONSTANTS.topic_repo_note_max_chars };
}

/** A domain's topics, the oldest first: their ids are made in the order of time. */
function topicsOf(hubId: string, topics: DomainEntry["data"]["topics"], withRepos: boolean): Topic[] {
  return Object.values(topics)
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((topic) => topicView(hubId, topic, withRepos));
}

export function topicView(hubId: string, { id, name, main_session, created_at, open, closed, version, home, repos }: SessionTopic, withRepos: boolean): Topic {
  return {
    id: scoped(hubId, id),
    domain: hubId,
    name,
    main: scoped(hubId, main_session),
    created_at,
    open,
    closed,
    version,
    ...(withRepos && home && { home: { ...home, device: scoped(hubId, home.device), ...(home.files && { files: scoped(hubId, home.files) }) } }),
    ...(withRepos && repos && { repos: repos.map((r) => ({ ...r, device: scoped(hubId, r.device) })) }),
  };
}

function domainName(entry: DomainEntry): string {
  return entry.data.domain?.name ?? entry.info.name;
}

/** All checkouts of a domain, including empty destinations available in the project picker. */
function worktreesOf(hubId: string, workspaces: readonly CoveWorkspace[], devices: Readonly<Record<string, Device>>): Snapshot["worktrees"] {
  return workspaces.flatMap((ws) =>
    ws.worktrees.map((wt) => ({
      id: wt.id,
      machine: scoped(hubId, ws.device),
      repo: projectName(ws),
      branch: branchName(wt, devices[ws.device]?.platform),
      path: wt.path,
      project: ws.id,
      ...(wt.main ? { main: true } : {}),
      ...(wt.uncommitted ? { uncommitted: wt.uncommitted } : {}),
    })),
  );
}

/**
 * The projects of a domain's devices, as the new-session page lists them (design/fixtures/targets.js): in the order the
 * hub assigns them (`worktree/list` and `worktrees` changes; the first is where a device starts). A git one with where its new
 * worktrees go and the local branches its checkouts are on; the rest of its branches come from `repo/branches` when the
 * new-worktree form opens.
 */
function projectsOf(hubId: string, workspaces: readonly CoveWorkspace[]): Project[] {
  return workspaces.map((ws) => ({
    machine: scoped(hubId, ws.device),
    name: projectName(ws),
    path: ws.path,
    id: ws.id,
    ...(ws.kind === "git" ? { git: { worktrees_dir: ws.worktrees_dir ?? "", branches: [...new Set(ws.worktrees.flatMap((wt) => (wt.branch ? [wt.branch] : [])))], remote: [] } } : {}),
  }));
}

/** A project just added on a device as the new-session page's target: its main checkout, or the plain directory itself. */
export function targetOfWorkspace(hubId: string, ws: CoveWorkspace, platform?: string): Target {
  const main = ws.kind === "git" ? ws.worktrees.find((wt) => wt.main) : undefined;
  return { machine: scoped(hubId, ws.device), repo: projectName(ws), branch: main ? branchName(main, platform) : "", project: ws.id };
}

/** Why a domain cannot be used, as the bottom area says it (states.md §2): out of reach, or a version on either side. */
function hubState(entry: DomainEntry): NonNullable<Snapshot["domains"][number]["hub"]> | null {
  const notice = domainNoticeOf(entry);
  if (notice?.kind === "client_outdated" || notice?.kind === "hub_outdated") return notice.kind;
  return entry.ready ? null : "unreachable";
}

/** The devices of a domain that run sessions (its nodes), with what their hardware mark is drawn from. */
function machinesOf(hubId: string, devices: readonly Device[]): Snapshot["machines"] {
  return devices.flatMap((d) =>
    d.node ? [{ id: scoped(hubId, d.id), domain: hubId, name: d.name, platform: d.platform, ...(d.model ? { model: d.model } : {}), ...(d.node.online ? {} : { status: "offline" as const }) }] : [],
  );
}

/**
 * The session tree's snapshot of every domain. A domain without a ready link is `unreachable` (or says which side
 * has to be updated): its sessions keep their last known place but their state is unknown (hollow, never red), and
 * nothing can be sent there.
 * `extraArchived` merges paged archived sessions (api.md §3.2) without duplicating live sessions.
 */
export function snapshotOf(hub: HubData, now: string, timeZone: string, extraArchived?: Readonly<Record<string, readonly CoveSession[]>>): Snapshot {
  const projects: Project[] = [];
  const topics: Topic[] = [];
  const snap: Snapshot = { now, time_zone: timeZone, domains: [], machines: [], worktrees: [], projects, sessions: [], archived: [], topics };
  for (const hubId of hub.order) {
    const entry = hub.domains[hubId];
    if (!entry) continue;
    const state = hubState(entry);
    const logo = entry.data.domain?.logo;
    const topicRepos = topicRepoLimits(entry);
    snap.domains.push({ id: hubId, ...(topicRepos && { topicRepos }), name: domainName(entry), ...(logo ? { logo } : {}), ...(state ? { hub: state } : {}) });
    snap.machines.push(...machinesOf(hubId, Object.values(entry.data.devices)));
    const workspaces = Object.values(entry.data.workspaces).sort(compareWorkspaceOrder);
    const imported = workspaces.filter((ws) => !ws.home_topic);
    snap.worktrees.push(...worktreesOf(hubId, imported, entry.data.devices));
    projects.push(...projectsOf(hubId, imported));
    topics.push(...topicsOf(hubId, entry.data.topics, !!topicRepos));
    const liveIds = new Set<string>();
    const archivedById = new Map<string, CoveSession>();
    for (const s of Object.values(entry.data.sessions)) {
      if (s.archived_at) archivedById.set(s.summary.id, s);
      else {
        liveIds.add(s.summary.id);
        snap.sessions.push(sessionOf(hubId, s, workspaces, entry.data.devices[s.device]?.platform, entry.data.topics));
      }
    }
    for (const s of extraArchived?.[hubId] ?? []) {
      if (!liveIds.has(s.summary.id) && !archivedById.has(s.summary.id)) archivedById.set(s.summary.id, s);
    }
    for (const s of archivedById.values()) snap.archived.push(sessionOf(hubId, s, workspaces, entry.data.devices[s.device]?.platform, entry.data.topics));
  }
  snap.sessions.sort((a, b) => a.opened_at.localeCompare(b.opened_at) || a.id.localeCompare(b.id));
  snap.archived.sort((a, b) => (b.closed_at ?? "").localeCompare(a.closed_at ?? "") || b.id.localeCompare(a.id));
  return snap;
}

const GB = 1024 ** 3;
const gb = (bytes: number) => Math.round((bytes / GB) * 10) / 10;

/** A backup's size as the device module writes it: MB below a GB. */
const sizeText = (bytes: number) => (bytes < GB ? `${Math.round((bytes / 1024 ** 2) * 10) / 10} MB` : `${gb(bytes)} GB`);

/** CPU as the average of the cores and each core's, memory and disk as used / total GB, the disk's free GB, the load and how long it has been up. */
function usageOf(r: Resources) {
  const cores = r.cpu.per_core;
  const cpu = cores.length > 0 ? Math.round(cores.reduce((a, b) => a + b, 0) / cores.length) : 0;
  return {
    cpu,
    cores: [...cores],
    load: r.cpu.load,
    memory: [gb(r.memory.used_bytes), gb(r.memory.total_bytes)] as [number, number],
    disk: [gb(r.disk.used_bytes), gb(r.disk.total_bytes)] as [number, number],
    disk_free: gb(r.disk.free_bytes),
    uptime_s: r.uptime_s,
  };
}

function hubSettings(hubId: string, domain: Domain | undefined, devices: readonly Device[], info: DomainEntry["info"]) {
  const hubDevice = devices.find((d) => d.is_hub);
  // Before the domain is read (offline, nothing cached): the defaults a new domain starts with.
  const backup = domain?.settings.backup.value ?? SETTING_DEFAULTS.backup;
  const connection = domain?.settings.connection.value ?? SETTING_DEFAULTS.connection;
  const last = domain?.backup.last;
  return {
    address: domain?.addrs[0] ?? info.addrs[0] ?? "",
    addrs: domain?.addrs ?? [...info.addrs],
    fingerprint: domain?.fingerprint ?? info.fingerprint,
    pin: domain?.fingerprint ?? info.fingerprint,
    hub: { device: hubDevice ? scoped(hubId, hubDevice.id) : "", runtime: domain?.install ?? hubDevice?.hub?.install ?? "direct" },
    available: domain?.update.available?.version,
    check_failed: !!domain?.update.check_error,
    checking: !!domain?.update.checking,
    hub_version: domain?.hub_version ?? hubDevice?.hub?.version ?? "",
    attachment_limit: Math.round(connection.attachment_max_bytes / 1024 ** 2),
    ...(domain ? { recovery: domain.recovery_method } : {}),
    backup: {
      daily: backup.auto,
      keep_days: backup.keep_daily,
      keep_weeks: backup.keep_weekly,
      location: domain?.settings.backup.value.path ?? "",
      running: domain?.backup.running ?? false,
      ...(last
        ? { last: { at: last.at, result: last.ok ? "ok" : "failed", size: last.size_bytes === undefined ? "" : sizeText(last.size_bytes), ...(last.error ? { reason: last.error } : {}) } }
        : {}),
    },
  };
}

/** The devices this window runs on, one per domain (each hub keeps its own row of it). */
export function localDevices(hub: HubData): Set<string> {
  const mine = new Set<string>();
  for (const hubId of hub.order) for (const d of Object.values(hub.domains[hubId]?.data.devices ?? {})) if (d.local) mine.add(scoped(hubId, d.id));
  return mine;
}

/** A device as the device module shows it: what it is, and its latest sample (live, or the one it was listed with). */
function deviceInfo(d: Device, sample: Resources | undefined) {
  return {
    name: d.name,
    platform: d.platform === "ipados" ? "ios" : d.platform,
    ...(d.model ? { model: d.model } : {}),
    os: d.os_version ?? "",
    ...(d.arch ? { arch: d.arch } : {}),
    ...(sample ? { usage: usageOf(sample) } : {}),
  };
}

/** A newer node can run setups this version has no words for: their agents show as if nothing ran, as on iPhone. */
const isSetupKind = (kind: string) => kind === "install" || kind === "update" || kind === "login";

/** A node's version, when it was last seen, and all reported agents (ready, signed out, not installed; signed in or not unknown: null). */
function nodeInfo(node: NonNullable<Device["node"]>) {
  return {
    node: node.version,
    ...(node.last_seen_at ? { last_seen: node.last_seen_at } : {}),
    agents: node.agents.map((a) => ({
      agent: agentOf(a.agent),
      id: a.agent,
      // Known agents use the same localized names in the drawer, card and menus.
      ...(Object.hasOwn(AGENTS, a.agent) ? {} : { name: a.name }),
      installed: a.installed,
      version: a.version ?? "",
      ...(a.latest_version ? { latest: a.latest_version } : {}),
      ...(a.setup && isSetupKind(a.setup.kind) ? { setup: { kind: a.setup.kind, session: a.setup.session, ...(a.setup.pastes_code ? { pastesCode: true } : {}) } } : {}),
      ...(a.failed_setup && isSetupKind(a.failed_setup.kind) ? { failed: a.failed_setup } : {}),
      ...(a.finished_setup ? { finished: a.finished_setup.session } : {}),
      checkedAt: a.checked_at,
      logged_in: a.login.state === "unknown" ? null : a.login.state === "ok",
    })),
  };
}

/**
 * The device module of every domain, in the settings sample's shape: the hubs, the nodes with their agents,
 * every device with its latest sample, and the paired clients.
 */
export function settingsOf(hub: HubData, sample: SettingsData, appVersion: string): SettingsData {
  const domains: Record<string, unknown> = {};
  const machines: Record<string, unknown> = {};
  const devices: Record<string, unknown> = {};
  const clients: Record<string, unknown[]> = {};
  for (const hubId of hub.order) {
    const entry = hub.domains[hubId];
    if (!entry) continue;
    const list = Object.values(entry.data.devices);
    domains[hubId] = hubSettings(hubId, entry.data.domain, list, entry.info);
    clients[hubId] = list.flatMap((d) => d.clients.map((c) => ({ id: c.id, current: c.current, device: scoped(hubId, d.id), paired_at: c.paired_at, last_seen: c.last_seen_at ?? c.paired_at })));
    for (const d of list) {
      // Samples are live only: none while the hub is out of reach.
      devices[scoped(hubId, d.id)] = deviceInfo(d, entry.ready ? (entry.data.resources[d.id] ?? d.resources) : undefined);
      if (d.node) machines[scoped(hubId, d.id)] = nodeInfo(d.node);
    }
  }
  // Update versions and one-use codes belong to individual domains.
  return {
    ...sample,
    app: { version: appVersion },
    latest_node: "",
    pair: { code: "", join: "" },
    domains,
    machines,
    devices,
    clients,
  };
}
