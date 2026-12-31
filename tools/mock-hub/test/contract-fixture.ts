// Seed rows for the shared contract. All operations, authorization and notifications still run through MockHub.

import { createHash } from "node:crypto";
import { type Client, type CoveTask, type Device, type Provider, SHARED_CONSTANTS, type TaskRun } from "@cove/backend/ops";
import { work, workItems } from "../../../backend/test/contract/background-fixture.js";
import {
  type Actor,
  agent,
  backup,
  clientRelease,
  deviceName,
  domainName,
  ids,
  installableAgent,
  later,
  manualOnlyAgent,
  modelAgent,
  modelFields,
  newerVersion,
  now,
  path,
  type Seed,
  switchReceipts,
  taskAction,
  trigger,
  type Variant,
  version,
} from "../../../backend/test/contract/fixtures.js";
import { account, iconPng, libraryUrl, newLibraryUrl, otherManifest, packageRef, pluginEvent, pluginKey, pluginManifest, pluginSettings } from "../../../backend/test/contract/plugin-fixture.js";
import { firstResources, linuxResources, workspace } from "../../../backend/test/contract/topic-fixtures.js";
import type { MockState } from "../src/index.js";
import { nodeHost } from "../src/state.js";
import { runFields } from "../src/tasks.js";

const actor = (device: string) => ({ kind: "device", device }) as const;
const creator = actor(ids.personalDevice);
const isVariant = (seed: Seed, variant: Variant) => seed.kind === "variant" && seed.variant === variant;

export const seedActors: Partial<Record<Actor, { client: string; device: string; kind: "desktop" | "ios" }>> = {
  owner: { client: ids.ownerClient, device: ids.personalDevice, kind: "desktop" },
  owner_second: { client: ids.ownerSecondClient, device: ids.personalDevice, kind: "desktop" },
  other: { client: ids.otherClient, device: ids.otherDevice, kind: "desktop" },
  recipient: { client: ids.recipientClient, device: ids.linuxDevice, kind: "desktop" },
  phone: { client: ids.phoneClient, device: ids.personalDevice, kind: "ios" },
};

export const fakeToken = (caller: string) => `local-contract-fixture-${caller}`;

function seedClients(state: MockState): Map<string, Client[]> {
  const clients = new Map<string, Client[]>();
  state.credentials.clear();
  for (const [caller, entry] of Object.entries(seedActors)) {
    const token = fakeToken(caller);
    state.credentials.set(token, { token, clientId: entry.client, deviceId: entry.device, revoked: false });
    const client: Client = { id: entry.client, kind: entry.kind, app_version: "9.0.0", paired_at: now, online: true, current: false };
    const list = clients.get(entry.device) ?? [];
    list.push(client);
    clients.set(entry.device, list);
  }
  return clients;
}

function seedDevices(state: MockState, seed: Seed, clients: ReadonlyMap<string, Client[]>): void {
  const resources = seed.kind === "topic" && seed.topic === "device_resources";
  function device(id: string, name: string, host: string): Device {
    const isHub = id === ids.personalDevice;
    return {
      id,
      name,
      platform: "linux",
      is_hub: isHub,
      ...(isHub ? { hub: { version: state.domain.hub_version, install: "direct" } } : {}),
      node: {
        host_id: host,
        version: state.domain.hub_version,
        online: true,
        agents: [
          { agent, name: "Fixture agent", installed: true, installable: true, login: { state: "ok" }, checked_at: now },
          { agent: installableAgent, name: "Fixture installable agent", installed: false, installable: true, login: { state: "na" }, checked_at: now },
          { agent: manualOnlyAgent, name: "Fixture manual agent", installed: true, installable: false, login: { state: "na" }, checked_at: now },
        ],
      },
      ...(resources && id === ids.personalDevice ? { resources: firstResources } : {}),
      ...(resources && id === ids.linuxDevice ? { resources: linuxResources } : {}),
      clients: clients.get(id) ?? [],
      online: true,
      local: false,
      version: isHub && isVariant(seed, "stale_device_version") ? version + 1 : version,
    };
  }
  state.devices.clear();
  state.devices.set(ids.personalDevice, device(ids.personalDevice, deviceName, ids.personalHost));
  state.devices.set(ids.linuxDevice, device(ids.linuxDevice, "Fixture linux node", ids.linuxHost));
  state.devices.set(ids.otherDevice, device(ids.otherDevice, "Fixture other workstation", ids.otherHost));
  state.deviceHardwareIds.clear();
  state.workspaces.clear();
  const uncommitted = isVariant(seed, "dirty_worktree") ? { uncommitted: 1 } : {};
  const idle = { id: ids.idleWorktree, name: "idle", path: `${path.repo}.worktrees/idle`, branch: "idle", main: false, live_sessions: 0, ...uncommitted };
  state.workspaces.set(ids.workspace, { ...workspace, position: 0, worktrees: [...workspace.worktrees.map((worktree) => ({ ...worktree })), idle] });
  state.workspaces.set(ids.plainWorkspace, { id: ids.plainWorkspace, position: 1, device: ids.personalDevice, kind: "dir", name: "Fixture directory", path: path.home, worktrees: [] });
}

function seedSessions(state: MockState, seed: Seed): void {
  const templates = [...state.sessions.values()];
  const live = templates.find((rec) => rec.archived_at === undefined);
  const archived = templates.find((rec) => rec.archived_at !== undefined);
  if (live === undefined || archived === undefined) throw new Error("expected live and archived mock session templates");
  state.sessions.clear();
  if (isVariant(seed, "empty")) return;
  for (const [id, deviceId] of [
    [ids.session, ids.personalDevice],
    [ids.secondSession, ids.personalDevice],
    [ids.otherSession, ids.otherDevice],
    [ids.archivedSession, ids.personalDevice],
  ] as const) {
    const template = id === ids.archivedSession ? archived : live;
    const createdBy = actor(deviceId);
    const branchGone = id === ids.archivedSession && isVariant(seed, "branch_gone");
    state.sessions.set(id, {
      ...template,
      id,
      device: deviceId,
      created_by: createdBy,
      worktree: branchGone ? { id: ids.missing, path: path.repo + "/gone", branch: "gone" } : { id: ids.mainWorktree, path: path.repo, branch: "main" },
      branch_gone: branchGone,
      ...(seed.kind === "pagination" && seed.op === "session/switch_history" && id === ids.session && { switches: [...switchReceipts] }),
      opened_at: now,
      ...(id === ids.archivedSession ? { service: ids.service, archived_at: now } : {}),
      session: {
        ...template.session,
        ...(id === ids.secondSession && { state: { ...template.session.state, background: work } }),
        id,
        title: "Unique fixture title",
        host: nodeHost(state.devices.get(deviceId)!),
        agent: { id: id === ids.session || id === ids.archivedSession ? modelAgent : agent, name: "Fixture agent", support: "supported" },
        workspace: { id: ids.workspace, name: "fixture/project", branch: "main" },
        ext: { _cove: { created_by: createdBy } },
        ...(id === ids.archivedSession ? { archived_at: now, resumable: true } : {}),
      },
      events: [],
      turns: [],
      items: id === ids.secondSession ? [...workItems] : [],
      inputs: [],
      interactions: [],
    });
  }
}

/** One topic: the second session, on its own. */
function seedTopics(state: MockState, seed: Seed): void {
  state.topics.clear();
  const topics = [{ id: ids.topic, name: "Existing fixture topic", main_session: ids.secondSession }];
  if (seed.kind === "pagination" && seed.op === "topic/list") topics.push({ id: ids.secondTopic, name: "Second fixture topic", main_session: ids.session });
  for (const topic of topics) {
    const main = state.sessions.get(topic.main_session);
    if (!main) continue;
    state.topics.set(topic.id, { ...topic, version, created_at: now, updated_at: now });
    main.topic = topic.id;
  }
}

function seedServicesAndTasks(state: MockState, seed: Seed): void {
  const service: Provider = {
    id: ids.service,
    agent: modelAgent,
    name: "Existing fixture provider",
    config_text: "ANTHROPIC_BASE_URL=https://fixture.invalid",
    key_last4: "0123",
    created_at: now,
    version,
  };
  state.providers.clear();
  state.models.clear();
  state.removedServices.clear();
  if (isVariant(seed, "removed_service")) state.removedServices.add(service.id);
  else state.providers.set(service.id, service);
  for (const [id, name] of [
    [ids.model, "fixture-model"],
    [ids.secondModel, "second-model"],
  ] as const)
    state.models.set(id, { ...modelFields, id, provider: service.id, name, version });
  if (seed.kind === "pagination" && seed.op === "provider/list") state.providers.set(ids.secondService, { ...service, id: ids.secondService, name: "Second fixture" });
  const run: TaskRun = { id: ids.taskRun, task: ids.task, planned_at: now, trigger: "schedule", state: "ok", started_at: now, finished_at: now };
  const ordinary: CoveTask = {
    id: ids.task,
    name: "Existing fixture task",
    triggers: [trigger],
    paused: false,
    action: { ...taskAction, attachments: [] },
    created_at: now,
    updated_at: now,
    created_by: creator,
    updated_by: creator,
    max_running: 1,
    next_at: later,
    ...runFields(isVariant(seed, "previous_run_active") ? [{ ...run, state: "running" }] : [run]),
    unseen_failure: false,
    version,
  };
  const paused: CoveTask = {
    ...ordinary,
    id: ids.pausedTask,
    name: "Paused fixture task",
    action: { ...taskAction, attachments: [] },
    paused: true,
    paused_reason: isVariant(seed, "task_once_done") ? "once_done" : "user",
  };
  delete paused.next_at;
  delete paused.last_run;
  const waiting: TaskRun = { id: ids.queuedRun, task: ids.pausedTask, planned_at: now, trigger: "schedule", state: "queued" };
  Object.assign(paused, runFields([waiting]));
  state.tasks.clear();
  state.tasks.set(ids.task, ordinary);
  state.tasks.set(ids.pausedTask, paused);
  state.taskRuns.clear();
  state.taskRuns.set(ids.pausedTask, [waiting]);
  state.taskRuns.set(ids.task, isVariant(seed, "previous_run_active") ? [{ ...run, state: "running" }] : [run]);
  if (seed.kind === "pagination" && seed.op === "task/runs") state.taskRuns.get(ids.task)?.push({ ...run, id: ids.secondTaskRun });
}

function seedFiles(state: MockState, seed: Seed): void {
  state.fs.clear();
  for (const dir of [path.home, path.repo, path.addedRepo]) state.fs.set(dir, { path: dir, kind: "dir", mtime: now });
  state.fs.set(path.file, { path: path.file, kind: "file", mtime: now, content: "fixture file\n", git: "M", diffLines: ["-old text", "+fixture file"] });
  state.fs.set(path.bigFile, { path: path.bigFile, kind: "file", mtime: now, content: "x".repeat(SHARED_CONSTANTS.fs_edit_max_bytes + 1), git: "A" });
  state.fs.set(path.privateAlias, { path: path.privateAlias, kind: "link", mtime: now });
  state.fs.set(path.outside, { path: path.outside, kind: "file", mtime: now, content: "read-only fixture file" });
  state.audit.length = 0;
  if (seed.kind === "pagination" && (seed.op === "session/ops" || seed.op === "audit/list")) {
    for (const id of [ids.auditEntry, ids.secondAuditEntry]) {
      state.audit.push({ id, at: now, actor: { kind: "agent", session: ids.secondSession }, op: "session/prompt", session: ids.session, outcome: "ok" });
    }
  }
}

export function seedMock(state: MockState, seed: Seed): void {
  state.domain = {
    ...state.domain,
    hub_id: ids.hub,
    name: domainName,
    settings: { ...state.domain.settings, backup: { value: backup, version } },
    backup: { ...state.domain.backup, running: isVariant(seed, "backup_running") },
    update: isVariant(seed, "no_update") ? {} : { available: { version: newerVersion } },
  };
  state.latestClient = clientRelease(state.domain.hub_version);
  const clients = seedClients(state);
  seedDevices(state, seed, clients);
  seedSessions(state, seed);
  seedTopics(state, seed);
  state.inbox.clear();
  if (!isVariant(seed, "empty")) {
    const entry = { kind: "done" as const, request: "turn", occurrence: now, waits: false, state: "open" as const, at: now, version };
    state.inbox.set(ids.inboxEntry, { ...entry, id: ids.inboxEntry, session: ids.secondSession });
    if (seed.kind === "pagination" && seed.op === "inbox/list") state.inbox.set(ids.secondInboxEntry, { ...entry, id: ids.secondInboxEntry, session: ids.session });
  }
  seedServicesAndTasks(state, seed);
  seedFiles(state, seed);
  const icon = createHash("sha256").update(iconPng).digest("hex");
  const offers = [
    { path: "plugins/fixture", manifest: pluginManifest, icon },
    { path: "plugins/other", manifest: otherManifest },
  ];
  const library = { name: "Fixture library", single: false, offers, skipped: [], checked_at: now };
  state.plugins = {
    repositories: new Map([
      [libraryUrl, library],
      [newLibraryUrl, library],
    ]),
    packages: new Map([[packageRef, offers]]),
    pictures: new Map([[icon, iconPng.toString("base64")]]),
    libraries: new Map([[ids.pluginLibrary, { id: ids.pluginLibrary, url: libraryUrl, ...library }]]),
    installed: new Map([
      [
        ids.plugin,
        {
          id: ids.plugin,
          manifest: pluginManifest,
          key: pluginKey,
          icon,
          account,
          created_at: now,
          settings: structuredClone(pluginSettings),
          state: "running",
          events: [{ id: ids.pluginEvent, plugin: ids.plugin, type: pluginEvent.type, title: pluginEvent.title, at: now, received_at: now, test: false }],
          version,
          library: { id: ids.pluginLibrary, path: "plugins/fixture" },
        },
      ],
    ]),
  };

  if (seed.kind === "pagination") {
    state.plugins.libraries.set(ids.secondPluginLibrary, { id: ids.secondPluginLibrary, url: newLibraryUrl, ...library });
    const first = state.plugins.installed.get(ids.plugin);
    if (first) {
      first.events.push({ id: ids.secondPluginEvent, plugin: ids.plugin, type: pluginEvent.type, title: pluginEvent.title, at: now, received_at: now, test: false });
      state.plugins.installed.set(ids.secondPlugin, { ...first, key: "second", id: ids.secondPlugin, events: [] });
    }
  }
  state.requests.clear();
  state.requests.set(ids.completedRequest, { request_id: ids.completedRequest, caller: ids.ownerClient, op: "_cove/worktree/create", fingerprint: "fixture", state: "done" });
  state.notifyPrefs = { pending: true, done: true, error: true, sound: true };
  state.notifications.length = 0;
}
