// Successful calls use seeded state, rather than guessed inputs produced from the Zod schemas.
import { createHash } from "node:crypto";
import type { JsonObject } from "@agent-bridge/protocol";

import type { OpName, OpParams } from "../../src/ops/index.js";
import {
  type Actor,
  agent,
  type Block,
  backup,
  branch,
  defaults,
  deviceName,
  domainName,
  ids,
  installableAgent,
  later,
  modelAgent,
  modelFields,
  newerVersion,
  path,
  prefs,
  rule,
  serviceKey,
  taskAction,
  trigger,
  version,
} from "./fixtures.js";
import { account, iconPng, libraryUrl, newLibraryUrl, offered, packageRef, pluginKey, pluginManifest, pluginSettings, roomOptions, toolResult, upgradeFrom } from "./plugin-fixture.js";

export interface OperationFixture<N extends OpName = OpName> {
  readonly block: Block;
  readonly params: OpParams<N> & JsonObject;
  readonly actor?: Actor;
  /** Stable result fields to check as well as the result schema; generated IDs are checked separately. */
  readonly returns?: JsonObject;
  /** Alternate valid fields for an idempotency mismatch, keeping the same request ID. */
  readonly different?: JsonObject;
}

type FixtureTable = { readonly [N in OpName]: OperationFixture<N> };

const live = { session: ids.session };
const archived = { session: ids.archivedSession };
const owned = { device: ids.personalDevice };
const linuxNode = { device: ids.linuxDevice };
const currentTask = { task: ids.task };
const currentTopic = { topic: ids.topic };
const currentEntry = { entry: ids.inboxEntry, version };
const file = { ...live, path: path.file };
const request = { request_id: ids.request };
const plugin = { plugin: ids.plugin };
const icon = createHash("sha256").update(iconPng).digest("hex");

export const operationFixtures: FixtureTable = {
  "request/get": { block: "B1", params: { request_id: ids.completedRequest }, returns: { state: "done", op: "_cove/worktree/create" } },
  "session/list": { block: "B4", params: {} },
  "session/create": {
    block: "B4",
    params: { ...request, ...owned, agent, place: { worktree: ids.mainWorktree } },
    returns: { session: { agent: { id: agent } } },
    different: { subdir: "docs" },
  },
  "session/resume_preview": { block: "B4", params: archived, returns: { needs: "ready", device_online: true, service_removed: false } },
  "session/resume": {
    block: "B4",
    params: { ...request, ...archived },
    returns: { session: { id: ids.archivedSession } },
    different: { location: "new_branch" },
  },
  "session/mark_seen": { block: "B4", params: { ...live, seen_at: later } },
  "session/events": { block: "M6", actor: "owner_cli", params: {} },
  "session/get": { block: "M6", actor: "owner_cli", params: live },
  "session/keys": { block: "M6", actor: "owner_cli", params: { ...request, ...live, keys: ["enter"] } },
  "session/task_output": { block: "B4", params: { session: ids.secondSession, task: "one" }, returns: { items: ["\x1b[32mb\x1b[0m", "a"] } },
  "session/monitor_events": { block: "B4", params: { session: ids.secondSession, task: "watch" } },
  "session/report_wait": { block: "B4", actor: "owner_cli", params: live },
  "session/read": {
    block: "B4",
    actor: "owner_cli",
    params: live,
    returns: { session: ids.session, turns: [{ id: "fixture-turn-1", user: ["Read the fixture"], replies: ["Fixture reply"] }] },
  },
  "session/switch_service": { block: "B6", params: { ...live, service: ids.service }, returns: { pending: { service: ids.service } } },
  "session/switch_history": { block: "B6", params: live, returns: { items: [] } },
  "session/ops": { block: "M6", params: live },
  "worktree/list": { block: "B4", params: owned },
  "worktree/create": {
    block: "B4",
    params: { ...request, workspace: ids.workspace, branch: { new: branch } },
    returns: { worktree: { branch, main: false } },
    different: { branch: { new: "fixture/different" } },
  },
  "worktree/remove": { block: "B4", actor: "owner_cli", params: { worktree: ids.idleWorktree } },
  "repo/branches": { block: "B4", params: { workspace: ids.workspace } },
  "repo/move": { block: "B4", params: { workspace: ids.workspace, before: ids.workspace } },
  "repo/remove": { block: "B4", params: { workspace: ids.plainWorkspace }, returns: {} },
  "repo/add": { block: "B5", params: { ...owned, path: path.addedRepo }, returns: { workspace: { device: ids.personalDevice, path: path.addedRepo } } },
  "fs/browse": { block: "B5", params: { ...owned, path: path.home }, returns: { path: path.home } },
  "fs/search": { block: "B4", params: { ...live, query: "readme", limit: 1 } },
  "fs/list": { block: "B7", params: { ...live, path: path.repo } },
  "fs/read": { block: "B7", params: file, returns: { binary: false, editable: true, eof: true } },
  "fs/write_chunk": { block: "B7", params: { ...file, offset: 0, total_bytes: 3, content_base64: "YWJj" }, returns: { offset: 3 } },
  "fs/write": {
    block: "B7",
    params: { ...request, ...live, path: path.newFile, text: "fixture text", base_version: null },
    different: { text: "other fixture text" },
  },
  "fs/trash": { block: "B7", params: file },
  "fs/download": { block: "B7", params: file },
  "fs/watch": { block: "B7", params: file },
  "fs/unwatch": { block: "B7", params: { watch: ids.watch } },
  "fs/git_status": { block: "B7", params: live },
  "fs/git_diff": { block: "B7", params: file },
  "device/list": { block: "B5", params: {} },
  "device/get": { block: "B5", params: owned, returns: { device: { id: ids.personalDevice, name: deviceName } } },
  "device/rename": {
    block: "B5",
    params: { ...owned, version, name: "Renamed workstation" },
    returns: { device: { id: ids.personalDevice, name: "Renamed workstation", version: version + 1 } },
  },
  "node/create_join": { block: "B5", params: request },
  "node/remove": { block: "B5", params: { ...request, ...linuxNode }, returns: { ended_sessions: 0 } },
  "client/revoke": { block: "B3", params: { client: ids.ownerSecondClient } },
  "client/create_pairing": { block: "B3", params: request },
  "agent/install": { block: "B6", params: { ...request, ...owned, agent: installableAgent } },
  "agent/update": { block: "B6", params: { ...request, ...owned, agent } },
  "agent/login": { block: "B6", params: { ...request, ...owned, agent } },
  "domain/get": { block: "B5", params: {}, returns: { domain: { hub_id: ids.hub, name: domainName } } },
  "domain/rename": { block: "B5", params: { name: "Renamed domain" }, returns: { domain: { hub_id: ids.hub, name: "Renamed domain" } } },
  "domain/set_logo": { block: "B5", params: {}, returns: { domain: { hub_id: ids.hub } } },
  "domain/update_settings": {
    block: "B5",
    params: { key: "backup", value: { ...backup, auto: !backup.auto }, version },
    returns: { domain: { settings: { backup: { value: { ...backup, auto: !backup.auto }, version: version + 1 } } } },
  },
  "backup/run": { block: "B5", params: request, returns: { domain: { hub_id: ids.hub } } },
  "update/check": { block: "B5", params: {}, returns: { domain: { hub_id: ids.hub } } },
  "update/start": { block: "B5", params: { ...request, version: newerVersion }, returns: { round: { version: newerVersion } } },
  "update/retry": { block: "B5", params: request, returns: { round: { version: newerVersion } } },
  "audit/list": { block: "B5", params: {}, actor: "owner_cli" },
  "doctor/run": { block: "B5", params: owned, actor: "owner_cli" },
  "provider/list": { block: "B6", params: {} },
  "provider/create": {
    block: "B6",
    params: { ...request, agent: modelAgent, name: "Fixture provider", config_text: `ANTHROPIC_BASE_URL=https://provider.invalid\nANTHROPIC_AUTH_TOKEN=${serviceKey}` },
    returns: { provider: { name: "Fixture provider", key_last4: serviceKey.slice(-4) } },
    different: { name: "Another provider" },
  },
  "provider/update": { block: "B6", params: { provider: ids.service, name: "Renamed provider", version }, returns: { provider: { id: ids.service, name: "Renamed provider", version: version + 1 } } },
  "provider/remove": { block: "B6", params: { provider: ids.service } },
  "model/list": { block: "B6", params: { provider: ids.service } },
  "model/create": {
    block: "B6",
    params: { ...request, ...modelFields, name: "another-model", provider: ids.service },
    returns: { model: { name: "another-model", provider: ids.service } },
    different: { name: "different-model" },
  },
  "model/update": { block: "B6", params: { model: ids.model, version, image_input: true }, returns: { model: { id: ids.model, version: version + 1, image_input: true } } },
  "model/remove": { block: "B6", params: { model: ids.model } },
  "model/menu": { block: "B6", params: { ...owned, agent: modelAgent, provider: ids.service }, returns: { provider: ids.service } },
  "topic/list": { block: "B4", params: {}, returns: { items: [{ id: ids.topic, main_session: ids.secondSession, open: 1, closed: 0 }] } },
  "topic/get": { block: "B4", params: currentTopic, returns: { topic: { id: ids.topic }, sessions: [{ id: ids.secondSession, main: true, agent }] } },
  "topic/start": {
    block: "B4",
    params: { ...request, ...owned, agent, place: { worktree: ids.mainWorktree }, topic_name: "Fixture topic" },
    returns: { session: { agent: { id: agent } }, topic: { name: "Fixture topic", open: 1 } },
    different: { topic_name: "Another topic" },
  },
  "topic/create": { block: "B4", params: { ...live, name: "Fixture topic" }, returns: { topic: { name: "Fixture topic", main_session: ids.session } } },
  "topic/replace": {
    block: "B4",
    params: { ...request, ...owned, agent, place: { worktree: ids.mainWorktree }, ...currentTopic, replaces: ids.secondSession },
    returns: { session: { agent: { id: agent } }, topic: { id: ids.topic } },
    different: { subdir: "docs" },
  },
  "topic/repos": { block: "B4", params: { ...currentTopic, version, repos: [] }, returns: { topic: { id: ids.topic, version: version + 1 } } },
  "topic/rename": { block: "B4", params: { ...currentTopic, name: "Renamed topic", version }, returns: { topic: { id: ids.topic, name: "Renamed topic", version: version + 1 } } },
  "topic/dissolve": { block: "B4", params: { ...currentTopic, close_sessions: false } },
  "inbox/list": { block: "B4", params: {}, returns: { items: [{ id: ids.inboxEntry, kind: "done", session: ids.secondSession, waits: false }] } },
  "inbox/done": { block: "B4", params: currentEntry, returns: { entry: { id: ids.inboxEntry, state: "done", version: version + 1 } } },
  "inbox/later": { block: "B4", params: currentEntry, returns: { entry: { id: ids.inboxEntry, state: "later", version: version + 1 } } },
  "inbox/restore": { block: "B4", params: currentEntry, returns: { entry: { id: ids.inboxEntry, state: "open", version: version + 1 } } },
  "task/list": { block: "B8", params: {} },
  "task/get": { block: "B8", params: currentTask, returns: { task: { id: ids.task } } },
  "task/create": {
    block: "B8",
    params: { ...request, name: "Fixture task", triggers: [trigger], action: { ...taskAction, attachments: [] } },
    returns: { task: { created_by: { kind: "device", device: ids.personalDevice, client: ids.ownerClient }, name: "Fixture task", triggers: [trigger], max_running: 1, queued: 0 } },
    different: { name: "Different fixture task" },
  },
  "task/update": { block: "B8", params: { ...currentTask, changes: { name: "Renamed task" }, version }, returns: { task: { id: ids.task, name: "Renamed task" } } },
  "task/delete": { block: "B8", params: currentTask },
  "task/duplicate": {
    block: "B8",
    params: { ...request, ...currentTask },
    returns: { task: { paused: true, created_by: { kind: "device", device: ids.personalDevice, client: ids.ownerClient } } },
    different: { task: ids.pausedTask },
  },
  "task/pause": { block: "B8", params: currentTask, returns: { task: { id: ids.task, paused: true } } },
  "task/resume": { block: "B8", params: { task: ids.pausedTask }, returns: { task: { id: ids.pausedTask, paused: false } } },
  "task/run": { block: "B8", params: { ...request, ...currentTask }, returns: { run: { task: ids.task, trigger: "manual" } }, different: { task: ids.pausedTask } },
  "task/cancel_run": { block: "B8", params: { run: ids.queuedRun }, returns: { run: { id: ids.queuedRun, state: "skipped", reason: "cancelled" } } },
  "task/runs": { block: "B8", params: currentTask },
  "task/preview": { block: "B8", params: { rule, timezone: "UTC", count: 1 }, returns: { next: [later] } },
  "task/mark_seen": { block: "B8", params: currentTask, returns: { task: { id: ids.task, unseen_failure: false } } },
  "plugin/list": { block: "B10", params: {}, returns: { items: [{ id: ids.plugin, key: pluginKey, state: "running", account, icon }] } },
  "plugin/get": { block: "B10", params: { plugin: pluginKey }, returns: { plugin: { id: ids.plugin }, manifest: { id: pluginManifest.id }, settings: pluginSettings } },
  "plugin/icon": { block: "B10", params: { icon }, returns: { png: Buffer.from(iconPng).toString("base64") } },
  "plugin/library_list": { block: "B10", params: {}, returns: { items: [{ id: ids.pluginLibrary, url: libraryUrl, single: false }] } },
  "plugin/library_add": { block: "B10", params: { ...request, url: newLibraryUrl }, returns: { library: { url: newLibraryUrl, name: "Fixture library" } }, different: { url: libraryUrl } },
  "plugin/library_refresh": { block: "B10", params: { library: ids.pluginLibrary }, returns: { library: { id: ids.pluginLibrary } } },
  "plugin/library_remove": { block: "B10", params: { library: ids.pluginLibrary } },
  "plugin/preview": { block: "B10", params: { package: packageRef }, returns: { offers: [{ path: "plugins/fixture" }, { path: "plugins/other" }] } },
  "plugin/install": { block: "B10", params: { ...request, source: offered }, returns: { plugin: { key: "other", kind: "other", library: ids.pluginLibrary } }, different: { key: "another" } },
  "plugin/upgrade": {
    block: "B10",
    params: { ...request, ...plugin, source: upgradeFrom },
    returns: { plugin: { id: ids.plugin, installed_version: "1.1.0", account } },
    different: { plugin: pluginKey },
  },
  "plugin/update": { block: "B10", params: { ...plugin, version, enabled: false }, returns: { plugin: { id: ids.plugin, state: "disabled", version: version + 1 } } },
  "plugin/config_options": { block: "B10", params: { ...plugin, key: "rooms" }, returns: { options: roomOptions } },
  "plugin/restart": { block: "B10", params: plugin, returns: { plugin: { id: ids.plugin } } },
  "plugin/sign_out": { block: "B10", params: plugin, returns: { plugin: { id: ids.plugin, state: "needs_login" } } },
  "plugin/remove": { block: "B10", params: plugin },
  "plugin/login_start": { block: "B10", params: plugin, returns: { plugin: { id: ids.plugin, login: { step: { kind: "form" } } } } },
  "plugin/login_answer": { block: "B10", params: { ...plugin, login: ids.pluginLogin, turn: 2, values: { token: "fixture-token" } } },
  "plugin/login_cancel": { block: "B10", params: { ...plugin, login: ids.pluginLogin } },
  "plugin/recent": { block: "B10", params: plugin, returns: { events: [{ title: "Hello from the fixture" }] } },
  "plugin/events": { block: "B10", params: plugin, returns: { items: [{ id: ids.pluginEvent, plugin: ids.plugin, type: "message" }] } },
  "plugin/inbox": { block: "B10", actor: "owner_cli", params: { ...request, ...plugin, type: "message", enabled: true }, returns: {}, different: { enabled: false } },
  "plugin/forward": {
    block: "B10",
    actor: "owner_cli",
    params: { ...request, events: [{ ...plugin, id: ids.pluginEvent }], target: { kind: "new_session", ...owned, agent, place: { worktree: ids.mainWorktree } } },
    returns: {},
    different: { text: "Changed" },
  },
  "plugin/send_test": { block: "B10", params: { ...plugin, type: "message" }, returns: { event: { plugin: ids.plugin, type: "message", test: true } } },
  "plugin/tools": { block: "B10", actor: "owner_cli", params: {}, returns: { tools: [{ plugin: ids.plugin, plugin_key: pluginKey, name: "send", access: "write", account: account.name }] } },
  "plugin/deliver": {
    block: "B10",
    params: { ...request, events: [ids.pluginEvent], target: { kind: "new_session", ...owned, agent, place: { worktree: ids.mainWorktree } } },
    returns: {},
    different: { text: "Changed" },
  },
  "plugin/approval": { block: "B10", params: { approval: "fixture-approval" }, returns: { title: "Review message", plugin: "Fixture", verb: "Send", blocks: [{ kind: "text", text: "hi" }] } },
  "plugin/answer": { block: "B10", params: { approval: "fixture-approval", allow: false } },
  "plugin/call_tool": { block: "B10", params: { ...request, ...plugin, tool: "send", arguments: { text: "hi" } }, returns: toolResult, different: { arguments: { text: "bye" } } },
  "plugin/logs": { block: "B10", params: plugin, returns: { lines: [] } },
  "push/register": {
    block: "B9",
    actor: "phone",
    params: { token: "cafebeef", environment: "sandbox", public_key: "CQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=", key_id: "fixture-key" },
  },
  "push/unregister": { block: "B9", actor: "phone", params: {} },
  "client/notify_prefs": { block: "B3", params: {}, returns: { prefs: defaults } },
  "client/set_notify_prefs": { block: "B3", params: { prefs }, returns: { prefs } },
  "presence/report": { block: "B9", params: { active: true, foreground_session: ids.session } },
};
