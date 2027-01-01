// Which handler answers each `_cove` operation this hub implements. Each entry checks its params against the
// operation's schema first (the boundary), so a handler only ever sees valid input. Operations of later milestones
// are in the table of `ops/` but not here yet; the gateway answers them `method_not_found`.

import type { JsonValue } from "@agent-bridge/protocol";
import type * as z from "zod";
import { type CoveActor, type HubModule, OPS, type OpName, type OpParams, type OpResult } from "../../ops/index.js";
import type { SecretBox } from "../../platform/crypto.js";
import { fileTarget } from "../../shared/topic-home.js";
import type { SessionFactsRow } from "../db/repos/sessions.js";
import { type AgentSetupRegistry, agentInstall, agentLogin, agentUpdate } from "../handlers/agent-setup.js";
import { auditList, sessionOps } from "../handlers/audit.js";
import { monitorEvents, taskOutput } from "../handlers/background.js";
import { clientCreatePairing, clientNotifyPrefs, clientRevoke } from "../handlers/clients.js";
import { type Caller, type CallRequest, type Effects, type Handled, jsonObject, type NodeDeps } from "../handlers/context.js";
import { deviceGet, deviceList, deviceRename } from "../handlers/devices.js";
import { doctorRun } from "../handlers/doctor.js";
import { backupRun, domainGet, domainRename, domainSetLogo, domainUpdateSettings, updateCheck } from "../handlers/domain.js";
import { fsBrowse, fsGitDiff, fsGitStatus, fsList, fsRead, fsTrash, fsWrite, fsWriteChunk, repoAdd } from "../handlers/fs.js";
import type { FsDownloadRegistry } from "../handlers/fs-downloads.js";
import type { FsWatchCaller, FsWatchHub } from "../handlers/fs-watch.js";
import { nodeCreateJoin, nodeRemove } from "../handlers/nodes.js";
import { peerGet, peerKeys } from "../handlers/peer.js";
import { readLetter, type SessionReads, sessionRead } from "../handlers/read.js";
import { sessionList, sessionMarkSeen } from "../handlers/sessions.js";
import { sessionSwitchHistory, sessionSwitchService } from "../handlers/switch-service.js";
import { type UpdateHandlerDeps, updateRetry, updateStart } from "../handlers/updates.js";
import { fsSearch, repoBranches, repoMove, repoRemove, requestGet, worktreeCreate, worktreeList, worktreeRemove } from "../handlers/worktrees.js";
import type { Inbox } from "../modules/inbox/service.js";
import type { PluginModule } from "../modules/plugins/module.js";
import {
  type PluginOpDeps,
  pluginCallTool,
  pluginConfigOptions,
  pluginEvents,
  pluginGet,
  pluginIcon,
  pluginInstall,
  pluginLibraryAdd,
  pluginLibraryList,
  pluginLibraryRefresh,
  pluginLibraryRemove,
  pluginList,
  pluginLoginAnswer,
  pluginLoginCancel,
  pluginLoginStart,
  pluginLogs,
  pluginPreview,
  pluginRecent,
  pluginRemove,
  pluginRestart,
  pluginSendTest,
  pluginSignOut,
  pluginTools,
  pluginUpdate,
  pluginUpgrade,
} from "../modules/plugins/ops.js";
import type { PushCoordinator } from "../modules/push/coordinator.js";
import { type Outcome, ok, refuse } from "../outcome.js";
import type { Presence } from "../presence.js";
import {
  type TaskDeps,
  taskCancelRun,
  taskCreate,
  taskDelete,
  taskDuplicate,
  taskGet,
  taskList,
  taskMarkSeen,
  taskPause,
  taskPreview,
  taskResume,
  taskRun,
  taskRuns,
  taskUpdate,
} from "../schedules/ops.js";
import type { Schedules } from "../schedules/service.js";
import { modelCreate, modelList, modelMenu, modelRemove, modelUpdate, providerCreate, providerList, providerRemove, providerUpdate } from "../services/ops.js";
import { sessionCreate } from "../sessions/create.js";
import { reportWait } from "../sessions/delegations.js";
import type { HubAbp, SessionDeps } from "../sessions/deps.js";
import type { InFlightLaunches } from "../sessions/launches.js";
import { authoredInput } from "../sessions/letter.js";
import { sessionResume, sessionResumePreview } from "../sessions/resume.js";
import type { SwitchCoordinator } from "../sessions/switch-coordinator.js";
import { topicCreate, topicDissolve, topicGet, topicList, topicRename, topicReplace, topicRepos, topicStart } from "../topics/ops.js";
import type { PeerEvents } from "../watch/peer-events.js";
import { inboxChange } from "./cli-events.js";
import { deliverEvents, forwardEvents } from "./delivery.js";
import type { Gateway } from "./gateway.js";
import type { HubSelf } from "./self.js";

/** The hub's own ABP calls and its launches in flight: what the session handlers need beyond `HandlerDeps`. */
export interface SessionPorts {
  readonly pause?: (ms: number) => Promise<void>;
  readonly abp: HubAbp;
  readonly launches: InFlightLaunches;
}

export type OpDeps = UpdateHandlerDeps &
  NodeDeps &
  SessionPorts & {
    readonly presence: Presence;
    readonly push: PushCoordinator | undefined;
    readonly inbox: Inbox | undefined;
    /** Absent while the module `automations` is off; its operations are refused before they get here. */
    readonly schedules: Schedules | undefined;
    /** Absent while the module `plugins` is off; its operations are refused before they get here. */
    readonly plugins: PluginModule | undefined;
    readonly modules: readonly HubModule[];
    readonly secretBox: SecretBox;
    readonly randomBytes: (count: number) => Uint8Array;
    readonly agentSetups: AgentSetupRegistry;
    readonly switchCoordinator: SwitchCoordinator;
    readonly fsDownloads: FsDownloadRegistry;
    readonly fsWatches: FsWatchHub;
    readonly gateway?: () => Gateway;
    readonly reads: SessionReads;
    readonly peerEvents: PeerEvents;
    readonly peer: Pick<HubSelf, "scoped">;
    /** The control protocol agreed with the node on a device; absent while it is offline. */
    readonly nodeProtocol?: ((device: string) => number | undefined) | undefined;
    /** Lets the background worker look for work now. */
    readonly wakeJobs?: (() => void) | undefined;
  };

export interface OpConnection {
  readonly id: string;
  readonly launchProgress?: SessionDeps["launchProgress"];
  isOpen(): boolean;
}

/** What one operation call has to work with, beyond its params. */
export interface OpContext {
  readonly deps: OpDeps;
  readonly caller: Caller;
  readonly connection?: OpConnection | undefined;
  /** Who it is, as a session's `created_by` records it. */
  readonly actor: CoveActor;
  /** The calling device, including for an actor identified by session. */
  readonly device?: string | undefined;
  /** The platform of the device the request names, when known. */
  readonly devicePlatform?: string | undefined;
  /** The session the request is about, as the gateway looked it up. */
  readonly session?: SessionFactsRow | undefined;
  /** The request id it carries, when it carries one. */
  readonly request?: CallRequest | undefined;
}

export type OpRun = (ctx: OpContext, params: unknown) => Promise<Outcome<{ readonly result: JsonValue; readonly effects?: Effects | undefined }>>;

/** One table entry: the operation's params schema checks the input, then `run` answers it. */
function entry<P, R extends object>(op: OpName, schema: z.ZodType<P>, run: (ctx: OpContext, params: P) => Promise<Outcome<Handled<R>>> | Outcome<Handled<R>>): readonly [OpName, OpRun] {
  const call: OpRun = async (ctx, raw) => {
    const parsed = schema.safeParse(raw ?? {});
    if (!parsed.success) return refuse("invalid_params");
    const out = await run(ctx, parsed.data);
    return out.ok ? ok({ result: jsonObject(out.value.result), effects: out.value.effects }) : out;
  };
  return [op, call];
}

/** `fs/search` and other session-bound node work runs on the session's device. */
function onSessionDevice<R>(ctx: OpContext, run: (device: string) => Promise<Outcome<Handled<R>>>): Promise<Outcome<Handled<R>>> {
  const device = ctx.session?.device;
  return device === undefined ? Promise.resolve(refuse("not_found")) : run(device);
}

async function onFileDevice<R>(ctx: OpContext, session: string, run: (device: string) => Promise<Outcome<Handled<R>>>): Promise<Outcome<Handled<R>>> {
  const target = fileTarget(session);
  if (!target) return onSessionDevice(ctx, run);
  if (!ctx.deps.modules.includes("topics")) return refuse("module_disabled", { module: "topics" });
  const { rows } = await ctx.deps.db.query(
    `select 1 from topic_homes h join session_topics t on t.id=h.topic join sessions s on s.id=t.main_session
   where h.topic=$1 and h.active and h.device=$2 and h.device=s.node_device_id`,
    [target.topic, target.device],
  );
  if (!rows.length) return refuse("not_found");
  if (!ctx.deps.nodes.homes?.(target.device)) return refuse("host_unreachable");
  return run(target.device);
}

function onWatchConnection<R>(ctx: OpContext, run: (caller: FsWatchCaller) => Promise<Outcome<Handled<R>>>): Promise<Outcome<Handled<R>>> {
  const connection = ctx.connection;
  return connection?.isOpen() ? run({ conn: connection.id }) : Promise.resolve(refuse("forbidden"));
}

function onPushClient<R>(ctx: OpContext, run: (push: PushCoordinator, client: string) => Promise<Outcome<Handled<R>>> | Outcome<Handled<R>>) {
  const { push } = ctx.deps;
  if (!push) return refuse("internal");
  return ctx.caller.client ? run(push, ctx.caller.client) : refuse("forbidden");
}

/** The hub keeps where the person is for whoever needs it; what they have on screen is seen. */
async function presenceReport(ctx: OpContext, p: OpParams<"presence/report">): Promise<Outcome<Handled<OpResult<"presence/report">>>> {
  const { connection, caller, deps } = ctx;
  if (caller.client === undefined || !connection?.isOpen()) return refuse("forbidden");
  const sessions = [...new Set([...(p.foreground_session ? [p.foreground_session] : []), ...(p.foreground_sessions ?? [])])];
  deps.presence.report(connection.id, caller.client, { active: p.active, sessions }, deps.clock.now().getTime());
  if (p.active) {
    await deps.push?.attended(caller.client, sessions);
    await deps.inbox?.attended(sessions);
  }
  return ok({ result: {} });
}

function onInbox<R>(ctx: OpContext, run: (inbox: Inbox) => Promise<Outcome<Handled<R>>>): Promise<Outcome<Handled<R>>> {
  const { inbox } = ctx.deps;
  return inbox ? run(inbox) : Promise.resolve(refuse("internal"));
}

async function inboxList(ctx: OpContext, inbox: Inbox, p: OpParams<"inbox/list">): Promise<Outcome<Handled<OpResult<"inbox/list">>>> {
  // Taken before reading: what changes meanwhile comes again.
  const cursor = ctx.deps.cursor("inbox");
  const page = await inbox.list(p);
  return page.ok ? ok({ result: { ...page.value, cursor } }) : page;
}

function onTasks<R>(ctx: OpContext, run: (deps: TaskDeps) => Promise<Outcome<Handled<R>>>): Promise<Outcome<Handled<R>>> {
  const { schedules } = ctx.deps;
  return schedules ? run({ ...ctx.deps, schedules }) : Promise.resolve(refuse("internal"));
}

function onPlugins<R>(ctx: OpContext, run: (deps: PluginOpDeps) => Promise<Outcome<Handled<R>>>): Promise<Outcome<Handled<R>>> {
  const { plugins } = ctx.deps;
  return plugins ? run({ ...ctx.deps, module: plugins, client: ctx.caller.client }) : Promise.resolve(refuse("internal"));
}

/** Session handlers take the actor stamped as the creator. */
function sessionCaller(ctx: OpContext): { readonly actor: CoveActor } {
  return { actor: ctx.actor };
}

function sessionDeps(ctx: OpContext): SessionDeps {
  return { ...ctx.deps, launchProgress: ctx.connection?.launchProgress };
}

function online(ctx: OpContext): (device: string) => boolean {
  return (device) => ctx.deps.live.node(device) !== undefined;
}

export const OP_HANDLERS: ReadonlyMap<OpName, OpRun> = new Map([
  entry("provider/list", OPS["provider/list"].params, (c, p) => providerList(c.deps, p)),
  entry("provider/create", OPS["provider/create"].params, (c, p) => providerCreate(c.deps, p)),
  entry("provider/update", OPS["provider/update"].params, (c, p) => providerUpdate(c.deps, p)),
  entry("provider/remove", OPS["provider/remove"].params, (c, p) => providerRemove(c.deps, p)),
  entry("model/list", OPS["model/list"].params, (c, p) => modelList(c.deps, p)),
  entry("model/create", OPS["model/create"].params, (c, p) => modelCreate(c.deps, p)),
  entry("model/update", OPS["model/update"].params, (c, p) => modelUpdate(c.deps, p)),
  entry("model/remove", OPS["model/remove"].params, (c, p) => modelRemove(c.deps, p)),
  entry("model/menu", OPS["model/menu"].params, (c, p) => modelMenu(c.deps, p)),
  entry("agent/install", OPS["agent/install"].params, (c, p) => agentInstall(c.deps, { ...sessionCaller(c), connection: c.connection }, p, c.request)),
  entry("agent/update", OPS["agent/update"].params, (c, p) => agentUpdate(c.deps, { ...sessionCaller(c), connection: c.connection }, p, c.request)),
  entry("agent/login", OPS["agent/login"].params, (c, p) => agentLogin(c.deps, { ...sessionCaller(c), connection: c.connection }, p, c.request)),
  entry("session/switch_service", OPS["session/switch_service"].params, (c, p) => sessionSwitchService(c.deps, p)),
  entry("session/switch_history", OPS["session/switch_history"].params, (c, p) => onSessionDevice(c, () => sessionSwitchHistory(c.deps, p))),
  entry("request/get", OPS["request/get"].params, (c, p) => requestGet(c.deps, c.caller, p)),
  entry("session/list", OPS["session/list"].params, (c, p) => sessionList(c.deps, p, c.actor)),
  entry("session/events", OPS["session/events"].params, async (c, p) => ok({ result: await c.deps.peerEvents.page(c.deps.db, p) })),
  entry("session/get", OPS["session/get"].params, (c, p) => onSessionDevice(c, () => peerGet(c.deps, p.session))),
  entry("session/keys", OPS["session/keys"].params, (c, p) => onSessionDevice(c, (device) => (c.session?.archived ? Promise.resolve(refuse("archived")) : peerKeys(c.deps, device, p, c.request)))),
  entry("session/task_output", OPS["session/task_output"].params, (c, p) => onSessionDevice(c, () => taskOutput(c.deps.db, p))),
  entry("session/monitor_events", OPS["session/monitor_events"].params, (c, p) => onSessionDevice(c, () => monitorEvents(c.deps.db, p))),
  entry("session/report_wait", OPS["session/report_wait"].params, (c, p) => reportWait(c.deps, c.actor, p)),
  entry("session/read", OPS["session/read"].params, (c, p) =>
    onSessionDevice(c, (device) => (p.input_id ? readLetter(c.deps.db, p.session, p.input_id, c.session?.archived === true) : sessionRead(c.deps, device, p))),
  ),
  entry("session/ops", OPS["session/ops"].params, (c, p) => onSessionDevice(c, () => sessionOps(c.deps, p))),
  entry("session/mark_seen", OPS["session/mark_seen"].params, (c, p) => sessionMarkSeen(c.deps, p)),
  entry("session/create", OPS["session/create"].params, (c, p) => sessionCreate(sessionDeps(c), sessionCaller(c), p, c.request)),
  entry("session/resume_preview", OPS["session/resume_preview"].params, (c, p) => sessionResumePreview({ ...c.deps, online: online(c) }, p)),
  entry("session/resume", OPS["session/resume"].params, async (c, p) =>
    sessionResume(sessionDeps(c), p.first_input ? { ...p, first_input: await authoredInput(c.deps.db, c.actor, p.first_input) } : p, c.request),
  ),
  entry("worktree/list", OPS["worktree/list"].params, (c, p) => worktreeList(c.deps, p)),
  entry("worktree/create", OPS["worktree/create"].params, (c, p) => worktreeCreate(c.deps, c.caller, p, c.request)),
  entry("worktree/remove", OPS["worktree/remove"].params, (c, p) => worktreeRemove(c.deps, c.caller, p)),
  entry("fs/browse", OPS["fs/browse"].params, (c, p) => fsBrowse(c.deps, c.caller, p, c.devicePlatform)),
  entry("repo/add", OPS["repo/add"].params, (c, p) => repoAdd(c.deps, c.caller, p)),
  entry("repo/branches", OPS["repo/branches"].params, (c, p) => repoBranches(c.deps, p)),
  entry("repo/move", OPS["repo/move"].params, (c, p) => repoMove(c.deps, p)),
  entry("repo/remove", OPS["repo/remove"].params, (c, p) => repoRemove(c.deps, p)),
  entry("fs/search", OPS["fs/search"].params, (c, p) => onFileDevice(c, p.session, (device) => fsSearch(c.deps, device, p))),
  entry("fs/list", OPS["fs/list"].params, (c, p) => onFileDevice(c, p.session, (device) => fsList(c.deps, device, p))),
  entry("fs/read", OPS["fs/read"].params, (c, p) => onFileDevice(c, p.session, (device) => fsRead(c.deps, device, p))),
  entry("fs/write_chunk", OPS["fs/write_chunk"].params, (c, p) => onFileDevice(c, p.session, (device) => fsWriteChunk(c.deps, device, p))),
  entry("fs/write", OPS["fs/write"].params, (c, p) => onFileDevice(c, p.session, (device) => fsWrite(c.deps, device, p, c.request))),
  entry("fs/trash", OPS["fs/trash"].params, (c, p) => onFileDevice(c, p.session, (device) => fsTrash(c.deps, device, p))),
  entry("fs/download", OPS["fs/download"].params, (c, p) => onFileDevice(c, p.session, (device) => c.deps.fsDownloads.prepare(device, c.caller, p))),
  entry("fs/watch", OPS["fs/watch"].params, (c, p) => onFileDevice(c, p.session, (device) => onWatchConnection(c, (caller) => c.deps.fsWatches.watch(device, caller, p)))),
  entry("fs/unwatch", OPS["fs/unwatch"].params, (c, p) => onWatchConnection(c, (caller) => c.deps.fsWatches.unwatch(caller, p))),
  entry("fs/git_status", OPS["fs/git_status"].params, (c, p) => onFileDevice(c, p.session, (device) => fsGitStatus(c.deps, device, p))),
  entry("fs/git_diff", OPS["fs/git_diff"].params, (c, p) => onFileDevice(c, p.session, (device) => fsGitDiff(c.deps, device, p))),
  entry("device/list", OPS["device/list"].params, (c, p) => deviceList(c.deps, c.caller, p)),
  entry("device/get", OPS["device/get"].params, (c, p) => deviceGet(c.deps, c.caller, p)),
  entry("device/rename", OPS["device/rename"].params, (c, p) => deviceRename(c.deps, c.caller, p)),
  entry("node/create_join", OPS["node/create_join"].params, (c, p) => nodeCreateJoin(c.deps, c.caller, p)),
  entry("node/remove", OPS["node/remove"].params, (c, p) => nodeRemove(c.deps, c.caller, p)),
  entry("client/create_pairing", OPS["client/create_pairing"].params, (c, p) => clientCreatePairing(c.deps, c.caller, p)),
  entry("client/revoke", OPS["client/revoke"].params, (c, p) => clientRevoke(c.deps, c.caller, p)),
  entry("inbox/list", OPS["inbox/list"].params, (c, p) => onInbox(c, (inbox) => inboxList(c, inbox, p))),
  entry("inbox/done", OPS["inbox/done"].params, (c, p) => onInbox(c, (inbox) => inbox.mark("inbox/done", p))),
  entry("inbox/later", OPS["inbox/later"].params, (c, p) => onInbox(c, (inbox) => inbox.mark("inbox/later", p))),
  entry("inbox/restore", OPS["inbox/restore"].params, (c, p) => onInbox(c, (inbox) => inbox.mark("inbox/restore", p))),
  entry("push/register", OPS["push/register"].params, (c, p) => onPushClient(c, (push, client) => push.register(client, p))),
  entry("push/unregister", OPS["push/unregister"].params, (c) => onPushClient(c, (push, client) => push.unregister(client))),
  entry("presence/report", OPS["presence/report"].params, (c, p) => presenceReport(c, p)),
  entry("client/notify_prefs", OPS["client/notify_prefs"].params, (c) => clientNotifyPrefs(c.deps, c.caller)),
  entry("client/set_notify_prefs", OPS["client/set_notify_prefs"].params, (c, p) => onPushClient(c, (push, client) => push.prefs(client, p.prefs))),
  entry("doctor/run", OPS["doctor/run"].params, (c, p) => doctorRun(c.deps, c.caller, p.device ?? c.device ?? c.deps.hub.id, p.fix ?? false)),
  entry("audit/list", OPS["audit/list"].params, (c, p) => auditList(c.deps, p)),
  entry("update/check", OPS["update/check"].params, (c) => updateCheck(c.deps)),
  entry("update/start", OPS["update/start"].params, (c, p) => updateStart(c.deps, p)),
  entry("update/retry", OPS["update/retry"].params, (c, p) => updateRetry(c.deps, p)),
  entry("domain/get", OPS["domain/get"].params, (c) => domainGet(c.deps)),
  entry("domain/rename", OPS["domain/rename"].params, (c, p) => domainRename(c.deps, p)),
  entry("domain/set_logo", OPS["domain/set_logo"].params, (c, p) => domainSetLogo(c.deps, p)),
  entry("domain/update_settings", OPS["domain/update_settings"].params, (c, p) => domainUpdateSettings(c.deps, p)),
  entry("task/list", OPS["task/list"].params, (c, p) => onTasks(c, (deps) => taskList(deps, p))),
  entry("task/get", OPS["task/get"].params, (c, p) => onTasks(c, (deps) => taskGet(deps, p))),
  entry("task/create", OPS["task/create"].params, (c, p) => onTasks(c, (deps) => taskCreate(deps, c.actor, p))),
  entry("task/update", OPS["task/update"].params, (c, p) => onTasks(c, (deps) => taskUpdate(deps, c.actor, p))),
  entry("task/delete", OPS["task/delete"].params, (c, p) => onTasks(c, (deps) => taskDelete(deps, p))),
  entry("task/duplicate", OPS["task/duplicate"].params, (c, p) => onTasks(c, (deps) => taskDuplicate(deps, c.actor, p))),
  entry("task/pause", OPS["task/pause"].params, (c, p) => onTasks(c, (deps) => taskPause(deps, p))),
  entry("task/resume", OPS["task/resume"].params, (c, p) => onTasks(c, (deps) => taskResume(deps, p))),
  entry("task/run", OPS["task/run"].params, (c, p) => onTasks(c, (deps) => taskRun(deps, p))),
  entry("task/cancel_run", OPS["task/cancel_run"].params, (c, p) => onTasks(c, (deps) => taskCancelRun(deps, p))),
  entry("task/runs", OPS["task/runs"].params, (c, p) => onTasks(c, (deps) => taskRuns(deps, p))),
  entry("task/preview", OPS["task/preview"].params, (c, p) => onTasks(c, (deps) => taskPreview(deps, p))),
  entry("task/mark_seen", OPS["task/mark_seen"].params, (c, p) => onTasks(c, (deps) => taskMarkSeen(deps, p))),
  entry("topic/list", OPS["topic/list"].params, (c, p) => topicList(c.deps, p)),
  entry("topic/get", OPS["topic/get"].params, (c, p) => topicGet(c.deps, p)),
  entry("topic/start", OPS["topic/start"].params, (c, p) => topicStart(sessionDeps(c), sessionCaller(c), p, c.request)),
  entry("topic/create", OPS["topic/create"].params, (c, p) => topicCreate(c.deps, p)),
  entry("topic/replace", OPS["topic/replace"].params, (c, p) => topicReplace(sessionDeps(c), sessionCaller(c), p, c.request)),
  entry("topic/repos", OPS["topic/repos"].params, (c, p) => topicRepos(c.deps, p)),
  entry("topic/rename", OPS["topic/rename"].params, (c, p) => topicRename(c.deps, p)),
  entry("topic/dissolve", OPS["topic/dissolve"].params, (c, p) => topicDissolve(c.deps, p)),
  entry("backup/run", OPS["backup/run"].params, (c) => backupRun(c.deps)),
  entry("plugin/list", OPS["plugin/list"].params, (c, p) => onPlugins(c, (deps) => pluginList(deps, p))),
  entry("plugin/get", OPS["plugin/get"].params, (c, p) => onPlugins(c, (deps) => pluginGet(deps, p))),
  entry("plugin/icon", OPS["plugin/icon"].params, (c, p) => onPlugins(c, (deps) => pluginIcon(deps, p))),
  entry("plugin/library_list", OPS["plugin/library_list"].params, (c, p) => onPlugins(c, (deps) => pluginLibraryList(deps, p))),
  entry("plugin/library_add", OPS["plugin/library_add"].params, (c, p) => onPlugins(c, (deps) => pluginLibraryAdd(deps, p))),
  entry("plugin/library_refresh", OPS["plugin/library_refresh"].params, (c, p) => onPlugins(c, (deps) => pluginLibraryRefresh(deps, p))),
  entry("plugin/library_remove", OPS["plugin/library_remove"].params, (c, p) => onPlugins(c, (deps) => pluginLibraryRemove(deps, p))),
  entry("plugin/preview", OPS["plugin/preview"].params, (c, p) => onPlugins(c, (deps) => pluginPreview(deps, p))),
  entry("plugin/install", OPS["plugin/install"].params, (c, p) => onPlugins(c, (deps) => pluginInstall(deps, p))),
  entry("plugin/upgrade", OPS["plugin/upgrade"].params, (c, p) => onPlugins(c, (deps) => pluginUpgrade(deps, p))),
  entry("plugin/update", OPS["plugin/update"].params, (c, p) => onPlugins(c, (deps) => pluginUpdate(deps, p))),
  entry("plugin/config_options", OPS["plugin/config_options"].params, (c, p) => onPlugins(c, (deps) => pluginConfigOptions(deps, p))),
  entry("plugin/restart", OPS["plugin/restart"].params, (c, p) => onPlugins(c, (deps) => pluginRestart(deps, p))),
  entry("plugin/sign_out", OPS["plugin/sign_out"].params, (c, p) => onPlugins(c, (deps) => pluginSignOut(deps, p))),
  entry("plugin/remove", OPS["plugin/remove"].params, (c, p) => onPlugins(c, (deps) => pluginRemove(deps, p))),
  entry("plugin/login_start", OPS["plugin/login_start"].params, (c, p) => onPlugins(c, (deps) => pluginLoginStart(deps, p))),
  entry("plugin/login_answer", OPS["plugin/login_answer"].params, (c, p) => onPlugins(c, (deps) => pluginLoginAnswer(deps, p))),
  entry("plugin/login_cancel", OPS["plugin/login_cancel"].params, (c, p) => onPlugins(c, (deps) => pluginLoginCancel(deps, p))),
  entry("plugin/recent", OPS["plugin/recent"].params, (c, p) => onPlugins(c, (deps) => pluginRecent(deps, p))),
  entry("plugin/events", OPS["plugin/events"].params, (c, p) => onPlugins(c, (deps) => pluginEvents(deps, p, c.deps.modules.includes("topics")))),
  entry("plugin/inbox", OPS["plugin/inbox"].params, (c, p) =>
    onPlugins(c, async (deps) => {
      const row = await inboxChange(deps.db, p);
      return row.ok ? pluginUpdate(deps, row.value) : row;
    }),
  ),
  entry("plugin/forward", OPS["plugin/forward"].params, (c, p) => (c.deps.gateway ? forwardEvents(c, p, c.deps.gateway()) : refuse("internal"))),
  entry("plugin/send_test", OPS["plugin/send_test"].params, (c, p) => onPlugins(c, (deps) => pluginSendTest(deps, p))),
  entry("plugin/tools", OPS["plugin/tools"].params, (c) => onPlugins(c, pluginTools)),
  entry("plugin/deliver", OPS["plugin/deliver"].params, (c, p) => (c.deps.gateway ? deliverEvents(c, p, c.deps.gateway()) : refuse("internal"))),
  entry("plugin/approval", OPS["plugin/approval"].params, async (c, p) =>
    c.caller.client ? (c.deps.plugins?.approvals?.get(p.approval) ?? refuse("module_disabled", { module: "inbox" })) : refuse("forbidden"),
  ),
  entry("plugin/answer", OPS["plugin/answer"].params, async (c, p) =>
    c.caller.client ? (c.deps.plugins?.approvals?.answer(p) ?? refuse("module_disabled", { module: "inbox" })) : refuse("forbidden"),
  ),
  entry("plugin/call_tool", OPS["plugin/call_tool"].params, (c, p) => onPlugins(c, (deps) => pluginCallTool(deps, p, c.actor, c.device))),
  entry("plugin/logs", OPS["plugin/logs"].params, (c, p) => onPlugins(c, (deps) => pluginLogs(deps, p))),
]);
