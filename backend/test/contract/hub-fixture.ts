// The shared contract fixtures as rows in the real hub's database. Only data goes in here; every operation, decision
// and notification still runs through the hub. Secrets are made from fixed bytes, so the target knows each actor's
// credential without the hub ever storing more than its hash.
import { createHash } from "node:crypto";

import { type SessionSummary, SessionSummarySchema } from "@agent-bridge/protocol";

import { hashSecret, makeSecret } from "../../src/hub/auth/secrets.js";
import { PostgresAbpStore } from "../../src/hub/db/abp-store/store.js";
import { replaceAgents } from "../../src/hub/db/repos/agents.js";
import { startBackup } from "../../src/hub/db/repos/backups.js";
import { insertClient } from "../../src/hub/db/repos/clients.js";
import { insertCredential } from "../../src/hub/db/repos/credentials.js";
import { insertDevice } from "../../src/hub/db/repos/devices.js";
import { writeEntries } from "../../src/hub/db/repos/inbox.js";
import { insertJob } from "../../src/hub/db/repos/jobs.js";
import { insertNode } from "../../src/hub/db/repos/nodes.js";
import { insertRetainedProfile } from "../../src/hub/db/repos/profile.js";
import { claimRequest, settleRequest } from "../../src/hub/db/repos/requests.js";
import { finishSwitch } from "../../src/hub/db/repos/session-services.js";
import { insertSettings } from "../../src/hub/db/repos/settings.js";
import { endRun, insertRun } from "../../src/hub/db/repos/task-runs.js";
import { insertTask } from "../../src/hub/db/repos/tasks.js";
import { gatherTopic, insertTopic } from "../../src/hub/db/repos/topics.js";
import { replaceWorkspaces } from "../../src/hub/db/repos/workspaces.js";
import { initialSettings } from "../../src/hub/domain/settings.js";
import { paramsHash } from "../../src/hub/gateway/requests.js";
import { saveModel } from "../../src/hub/services/models-repo.js";
import { insertProvider, removeProvider } from "../../src/hub/services/repo.js";
import type { CoveWorkspace, DeviceAgent } from "../../src/ops/index.js";
import type { SecretBox } from "../../src/platform/crypto.js";
import type { SqlDatabase } from "../../src/platform/db.js";
import { REQUEST_KEEP_MS } from "../../src/shared/constants.js";
import { work, workItems } from "./background-fixture.js";
import {
  type Actor,
  agent,
  backup,
  branch,
  deviceName,
  domainName,
  ids,
  installableAgent,
  later,
  manualOnlyAgent,
  modelAgent,
  modelFields,
  now,
  path,
  type Seed,
  switchReceipts,
  taskAction,
  trigger,
} from "./fixtures.js";
import { workspace } from "./topic-fixtures.js";

export const HUB_VERSION = "9.0.0";

/** Callers that connect over `/abp` with a client credential. They are all clients of the one user. */
export const wireActors: Partial<Record<Actor, { readonly client: string; readonly device: string; readonly kind: "desktop" | "ios" }>> = {
  owner: { client: ids.ownerClient, device: ids.personalDevice, kind: "desktop" },
  owner_second: { client: ids.ownerSecondClient, device: ids.personalDevice, kind: "desktop" },
  other: { client: ids.otherClient, device: ids.otherDevice, kind: "desktop" },
  recipient: { client: ids.recipientClient, device: ids.linuxDevice, kind: "desktop" },
  phone: { client: ids.phoneClient, device: ids.personalDevice, kind: "ios" },
};

/** Nodes in the fixture: their device and ABP host. */
export const fixtureNodes = [
  { device: ids.personalDevice, host: ids.personalHost },
  { device: ids.linuxDevice, host: ids.linuxHost },
  { device: ids.otherDevice, host: ids.otherHost },
] as const;

function fixedBytes(seed: string): Uint8Array {
  return new Uint8Array(createHash("sha256").update(seed).digest());
}

/** The client credential the fixture gives an actor. */
export function clientSecret(actor: Actor): string {
  return makeSecret("client", fixedBytes(`client:${actor}`));
}

/** The node credential the fixture gives a node's device. */
export function nodeSecret(device: string): string {
  return makeSecret("node", fixedBytes(`node:${device}`));
}

const agents: DeviceAgent[] = [
  { agent, name: "Fixture agent", installed: true, installable: true, login: { state: "ok" }, checked_at: now },
  { agent: installableAgent, name: "Fixture installable agent", installed: false, installable: true, login: { state: "unknown" }, checked_at: now },
  { agent: manualOnlyAgent, name: "Fixture manual agent", installed: true, installable: false, login: { state: "unknown" }, checked_at: now },
];

const COVE_NAMESPACE = "_cove";

function summary(id: string, device: string, client: string, host: string, archived: boolean): SessionSummary {
  const createdBy = { kind: "device", device, client };
  return SessionSummarySchema.parse({
    id,
    host: { id: host, name: device === ids.personalDevice ? deviceName : "Fixture node" },
    agent: { id: agent, name: "Fixture agent", support: "supported" },
    source: "terminal",
    workspace: { id: ids.workspace, name: "fixture/project", branch: "main" },
    title: "Unique fixture title",
    state: { presence: archived ? "exited" : "live", activity: "idle", since: now, fresh: true },
    created_at: now,
    updated_at: now,
    last_activity_at: now,
    ...(archived ? { archived_at: now } : {}),
    ext: { [COVE_NAMESPACE]: { created_by: createdBy } },
    pending_interactions: 0,
    pending_inputs: 0,
    read_only: false,
  });
}

async function seedDomain(db: SqlDatabase, at: Date): Promise<void> {
  await insertRetainedProfile(db, "Alex", at);
  await insertSettings(db, initialSettings({ name: domainName, backup_path: backup.path, recovery: "random" }), at);
}

async function seedDevices(db: SqlDatabase, at: Date): Promise<void> {
  await insertDevice(db, { id: ids.personalDevice, name: deviceName, hardware_id: "fixture-hw-personal", platform: "macos", is_hub: true }, at);
  await insertDevice(db, { id: ids.linuxDevice, name: "Fixture linux node", hardware_id: "fixture-hw-linux", platform: "linux" }, at);
  await insertDevice(db, { id: ids.otherDevice, name: "Fixture other workstation", hardware_id: "fixture-hw-other", platform: "macos" }, at);
  for (const node of fixtureNodes) {
    await insertNode(db, { device_id: node.device, host_id: node.host, version: HUB_VERSION, protocol: 1, install: "direct" }, at);
    await insertCredential(db, { kind: "node", id: `${node.device}-credential`, token_hash: hashSecret(nodeSecret(node.device)), node_device_id: node.device }, at);
    await replaceAgents(db, node.device, agents, at);
  }
  for (const [actor, entry] of Object.entries(wireActors)) {
    await insertClient(db, { id: entry.client, device_id: entry.device, kind: entry.kind, app_version: HUB_VERSION }, at);
    await insertCredential(db, { kind: "client", id: `${entry.client}-credential`, token_hash: hashSecret(clientSecret(actor as Actor)), client_id: entry.client }, at);
  }
  const idle = { id: ids.idleWorktree, name: "idle", path: `${path.repo}.worktrees/idle`, branch: "idle", main: false, live_sessions: 0 };
  const plain: CoveWorkspace = { id: ids.plainWorkspace, device: ids.personalDevice, kind: "dir", name: "Fixture directory", path: path.home, worktrees: [] };
  await replaceWorkspaces(db, ids.personalDevice, [{ ...workspace, worktrees: [...workspace.worktrees, idle] }, plain], at);
}

async function seedSessions(db: SqlDatabase, at: Date): Promise<void> {
  const store = new PostgresAbpStore(db);
  for (const [id, device, client, host, archived] of [
    [ids.session, ids.personalDevice, ids.ownerClient, ids.personalHost, false],
    [ids.secondSession, ids.personalDevice, ids.ownerClient, ids.personalHost, false],
    [ids.otherSession, ids.otherDevice, ids.otherClient, ids.otherHost, false],
    [ids.archivedSession, ids.personalDevice, ids.ownerClient, ids.personalHost, true],
  ] as const) {
    const createdBy = JSON.stringify({ kind: "device", device, client });
    await db.query(
      `insert into sessions (id, node_device_id, created_by, worktree_id, opened_at, archived_at, search_text, created_at, updated_at)
       values ($1, $2, $3::text::jsonb, $4, $5, $6, $7, $5, $5)`,
      [id, device, createdBy, ids.mainWorktree, at.toISOString(), archived ? at.toISOString() : null, "unique fixture title"],
    );
    const entry = summary(id, device, client, host, archived);
    if (id === ids.secondSession) entry.state.background = work;
    await store.putSummary(entry);
  }
  // One finished turn with what was asked and what was answered, for `session/read`. The second session keeps
  // it while a real bridge opens the first one (a bridge's first epoch clears that session's projection).
  for (const item of workItems) await store.putItem(ids.secondSession, 1, item);
  const atIso = at.toISOString();
  const source = { decoder: "fixture", decoder_version: "1", channel: "transcript" };
  for (const id of [ids.session, ids.secondSession]) {
    await store.putTurn(id, 1, { id: "fixture-turn-1", pos: 1, initiator: { kind: "user" }, status: "completed", started_at: atIso, ended_at: atIso });
    await store.putItem(id, 1, {
      id: "fixture-item-1",
      turn: "fixture-turn-1",
      pos: 1,
      rev: 1,
      actor: { kind: "user" },
      created_at: atIso,
      final: true,
      fallback: "Read the fixture",
      body: { type: "user_message", text: "Read the fixture", origin: "client" },
      source,
    });
    await store.putItem(id, 1, {
      id: "fixture-item-2",
      turn: "fixture-turn-1",
      pos: 2,
      rev: 1,
      actor: { kind: "agent" },
      created_at: atIso,
      final: true,
      fallback: "Fixture reply",
      body: { type: "agent_message", text: "Fixture reply" },
      source,
    });
  }
}

/** A topic of one session. */
async function seedTopic(db: SqlDatabase, topic: { id: string; name: string; main_session: string }, at: Date): Promise<void> {
  await db.transaction(async (tx) => {
    await insertTopic(tx, topic, at);
    await gatherTopic(tx, topic.id, topic.main_session, at);
  });
}

/** How a session's turn ended, waiting for the person. */
async function seedInbox(db: SqlDatabase, entry: { id: string; session: string }, at: Date): Promise<void> {
  const about = { key: `${entry.session}/end`, kind: "done" as const, session: entry.session, request: "turn", occurrence: now, revision: 1, waits: false, state: "open" as const, event_at: now };
  await db.transaction((tx) => writeEntries(tx, [about], () => entry.id, at));
}

/** A finished `worktree/create` of the owner client's, for `request/get`. */
async function seedRequests(db: SqlDatabase, at: Date): Promise<void> {
  const scope = `c:${ids.ownerClient}`;
  const params = { request_id: ids.completedRequest, workspace: ids.workspace, branch: { new: branch } };
  await claimRequest(db, { scope, request_id: ids.completedRequest, op: "_cove/worktree/create", params_hash: paramsHash(params), expires_at: new Date(at.getTime() + REQUEST_KEEP_MS) }, at);
  const result = { worktree: { id: ids.recoveredWorktree, name: "done", path: `${path.home}/done`, branch, main: false, live_sessions: 0 } };
  await settleRequest(db, scope, ids.completedRequest, { ok: true, result }, at);
}

/** One task on its schedule with a finished run, and one the user paused with a run in its queue. */
async function seedTasks(db: SqlDatabase, at: Date): Promise<void> {
  const by = { kind: "device" as const, device: ids.personalDevice, client: ids.ownerClient };
  const definition = { triggers: [trigger], action: { ...taskAction, attachments: [] }, max_running: 1, when_full: "queue" as const, close_session: false, same_session: false, report: true, by };
  const due = new Date(later);
  await insertTask(db, { ...definition, id: ids.task, name: "Existing fixture task", paused: false, next_at: due }, at);
  await insertTask(db, { ...definition, id: ids.pausedTask, name: "Paused fixture task", paused: true, next_at: undefined }, at);
  await insertJob(db, { id: `${ids.task}-due`, kind: "task_due", dedupe_key: ids.task, params: {}, run_at: due }, at);
  await insertRun(db, { id: ids.taskRun, task: ids.task, planned_at: now, trigger: "schedule", state: "running" }, at);
  await endRun(db, ids.taskRun, "running", { state: "ok" }, at);
  await insertRun(db, { id: ids.queuedRun, task: ids.pausedTask, planned_at: now, trigger: "schedule", state: "queued" }, at);
}

/** What a variant changes: only the precondition it names. */
export async function seedVariant(db: SqlDatabase, seed: Seed, at = new Date(now)): Promise<void> {
  if (seed.kind === "pagination" && seed.op === "task/runs")
    await insertRun(db, { id: ids.secondTaskRun, task: ids.task, planned_at: now, trigger: "manual", state: "skipped", reason: "cancelled" }, at);
  if (seed.kind === "pagination" && seed.op === "topic/list") await seedTopic(db, { id: ids.secondTopic, name: "Second fixture topic", main_session: ids.session }, at);
  if (seed.kind === "pagination" && seed.op === "inbox/list") await seedInbox(db, { id: ids.secondInboxEntry, session: ids.session }, at);
  if (seed.kind !== "variant") return;
  if (seed.variant === "branch_gone") await db.query("update sessions set worktree_id = $1 where id = $2", [ids.missing, ids.archivedSession]);
  if (seed.variant === "stale_device_version") await db.query("update devices set version = version + 1 where id = $1", [ids.personalDevice]);
  if (seed.variant === "task_once_done") {
    const once = [{ ...trigger, rule: { kind: "once", at: "2030-01-07T07:00" } }];
    await db.query("update tasks set triggers = $2::text::jsonb, paused_reason = 'once_done' where id = $1", [ids.pausedTask, JSON.stringify(once)]);
  }
  if (seed.variant === "previous_run_active") await db.query("update task_runs set state = 'running', finished_at = null, session_id = $2 where id = $1", [ids.taskRun, ids.session]);
  if (seed.variant === "backup_running") await startBackup(db, { id: ids.missing, trigger: "manual", path: `${backup.path}/running` }, at);
}

/** Writes the rows a seed starts from. */
export async function seedHub(db: SqlDatabase, seed: Seed): Promise<void> {
  const at = new Date(now);
  await seedDomain(db, at);
  await seedDevices(db, at);
  if (seed.kind !== "variant" || seed.variant !== "empty") {
    await seedSessions(db, at);
    await seedTopic(db, { id: ids.topic, name: "Existing fixture topic", main_session: ids.secondSession }, at);
    await seedInbox(db, { id: ids.inboxEntry, session: ids.secondSession }, at);
    await seedTasks(db, at);
  }
  await seedRequests(db, at);
  await seedVariant(db, seed, at);
}

/** Model service and its references are real rows. The live stack will open only the archived fixture on Bridge. */
export async function seedModelService(db: SqlDatabase, seed: Seed, box: SecretBox): Promise<void> {
  const at = new Date(now);
  for (const service of [
    { id: ids.service, name: "Fixture model service", base_url: "https://provider.invalid/anthropic", key: "fixture-seeded-model-key-a81b" },
    { id: ids.secondService, name: "Fixture second service", base_url: "https://provider.invalid/v1", key: "fixture-seeded-model-key-22bd" },
  ]) {
    const sealed = box.seal(service.id, JSON.stringify({ ANTHROPIC_AUTH_TOKEN: service.key }));
    await insertProvider(
      db,
      {
        id: service.id,
        agent: modelAgent,
        name: service.name,
        config_text: "ANTHROPIC_BASE_URL=" + service.base_url,
        sealed: { ...sealed, hint: service.key.slice(-4) },
      },
      at,
    );
  }
  for (const [id, name] of [
    [ids.model, "fixture-model"],
    [ids.secondModel, "second-model"],
  ] as const)
    await saveModel(db, { ...modelFields, id, name, version: 1, provider: ids.service });
  await db.query("update sessions set service_id = $1 where id in ($2,$3)", [ids.service, ids.session, ids.archivedSession]);
  const original = summary(ids.session, ids.personalDevice, ids.ownerClient, ids.personalHost, false);
  await new PostgresAbpStore(db).putSummary({
    ...original,
    agent: { ...original.agent, id: modelAgent, name: "Claude Code" },
  });
  if (seed.kind === "variant" && seed.variant === "removed_service") await removeProvider(db, ids.service, at);
  if (seed.kind === "pagination" && seed.op === "session/switch_history") {
    await db.transaction(async (tx) => {
      for (const record of [...switchReceipts].reverse()) await finishSwitch(tx, ids.session, { ...record.target, model_id: ids.model }, record);
    });
  }
}
