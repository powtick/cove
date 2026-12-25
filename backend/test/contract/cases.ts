import type { JsonObject } from "@agent-bridge/protocol";

import { type Milestone, OPS, type OpName } from "../../src/ops/index.js";
import { PAGE_MAX_LIMIT } from "../../src/shared/constants.js";
import type { ContractCase } from "./case.js";
import { type Actor, agent, branch, ids, manualOnlyAgent, newerVersion, path, rule, standard, variant, version } from "./fixtures.js";
import { operationFixtures } from "./operations.js";
import { offered, pluginKey } from "./plugin-fixture.js";

export const operations = Object.keys(operationFixtures) as OpName[];
export const pages = operations.filter((op) => OPS[op].paged);
export const requestWrites = operations.filter((op) => Object.hasOwn(operationFixtures[op].params, "request_id") && OPS[op].audit);
export const ownerActor = (op: OpName) => operationFixtures[op].actor ?? "owner";

function forOperation(op: OpName) {
  const params: JsonObject = operationFixtures[op].params;
  return { op, block: operationFixtures[op].block, actor: ownerActor(op), seed: standard, params } as const;
}

/** Whether any caller kind is refused this operation, so a denial case exists to write. */
export function hasDeniedCaller(op: OpName): boolean {
  const { callers } = OPS[op];
  return !(callers.includes("client") && callers.includes("cli") && callers.includes("task"));
}

function withCallerDenied(op: OpName): ContractCase | undefined {
  const base = forOperation(op);
  const { callers } = OPS[op];
  let actor: Actor;
  if (!callers.includes("client")) actor = "owner";
  else if (!callers.includes("cli")) actor = "owner_agent";
  else if (!callers.includes("task")) actor = "owner_task";
  else return undefined;
  return { ...base, title: "rejects the wrong caller", actor, expect: { error: "forbidden" } };
}

const errors: readonly ContractCase[] = [
  { ...forOperation("request/get"), title: "does not find a request id never used", params: { request_id: ids.missing }, expect: { error: "not_found" } },
  { ...forOperation("device/get"), title: "does not find an unknown device", params: { device: ids.missing }, expect: { error: "not_found" } },
  { ...forOperation("device/rename"), title: "rejects a name already in the domain", params: { device: ids.personalDevice, version, name: "fixture linux node" }, expect: { error: "name_taken" } },
  {
    ...forOperation("device/rename"),
    title: "returns the current object when a version is stale",
    seed: variant("stale_device_version"),
    expect: { error: "conflict", data: { current: { id: ids.personalDevice, version: version + 1 } } },
  },
  { ...forOperation("client/revoke"), title: "does not revoke its current client", params: { client: ids.ownerClient }, expect: { error: "is_current_client" } },
  { ...forOperation("client/revoke"), title: "does not revoke an unknown client", params: { client: ids.missing }, expect: { error: "not_found" } },
  { ...forOperation("node/remove"), title: "does not remove the hub device", params: { request_id: ids.request, device: ids.personalDevice }, expect: { error: "is_hub_device" } },
  {
    ...forOperation("agent/install"),
    title: "rejects an agent without installation capability",
    params: { request_id: ids.request, device: ids.personalDevice, agent: manualOnlyAgent },
    expect: { error: "not_installable" },
  },
  { ...forOperation("backup/run"), title: "does not start a second active backup", seed: variant("backup_running"), expect: { error: "backup_in_progress" } },
  {
    ...forOperation("update/start"),
    title: "reports a changed available release",
    params: { request_id: ids.request, version: "9.0.1" },
    expect: { error: "version_changed", data: { available: newerVersion } },
  },
  { ...forOperation("update/retry"), title: "cannot retry without an available release", seed: variant("no_update"), expect: { error: "no_update_available" } },
  {
    ...forOperation("session/resume_preview"),
    title: "does not preview continuation of a live session",
    params: { session: ids.session },
    expect: { error: "already_live" },
  },
  { ...forOperation("session/resume"), title: "needs a location when the branch is gone", seed: variant("branch_gone"), expect: { error: "location_required" } },
  {
    ...forOperation("session/create"),
    title: "takes back a new worktree nothing touched when the launch fails, answering the launch's own error",
    seed: variant("launch_fails_in_untouched_worktree"),
    params: { request_id: ids.request, device: ids.personalDevice, agent, place: { new_worktree: { workspace: ids.workspace, branch: { new: branch } } } },
    expect: { error: "launch_failed" },
  },
  {
    ...forOperation("session/create"),
    title: "reports a created worktree that was touched when the launch fails",
    seed: variant("launch_fails_in_touched_worktree"),
    params: { request_id: ids.request, device: ids.personalDevice, agent, place: { new_worktree: { workspace: ids.workspace, branch: { new: branch } } } },
    expect: { error: "worktree_created_session_failed", data: { worktree: { branch, main: false } } },
  },
  {
    ...forOperation("worktree/create"),
    title: "rejects an existing branch",
    params: { request_id: ids.request, workspace: ids.workspace, branch: { new: "main" } },
    expect: { error: "branch_exists", data: { branch: "main" } },
  },
  {
    ...forOperation("worktree/create"),
    title: "names the worktree a branch is checked out in",
    params: { request_id: ids.request, workspace: ids.workspace, branch: { existing: "main" } },
    expect: { error: "branch_checked_out", data: { worktree: { id: ids.mainWorktree, branch: "main" } } },
  },
  { ...forOperation("worktree/remove"), title: "rejects a missing name in the current repository", params: { cwd: path.repo, worktree: "missing" }, expect: { error: "not_found" } },
  { ...forOperation("worktree/remove"), title: "rejects a name in a plain directory", params: { cwd: path.home, worktree: "idle" }, expect: { error: "not_a_repo" } },
  { ...forOperation("worktree/remove"), title: "does not remove the main worktree", params: { worktree: ids.mainWorktree }, expect: { error: "is_main_worktree" } },
  { ...forOperation("worktree/remove"), title: "requires force for an uncommitted worktree", seed: variant("dirty_worktree"), expect: { error: "uncommitted_changes", data: { files: 1 } } },
  { ...forOperation("repo/remove"), title: "refuses a project with unarchived sessions", params: { workspace: ids.workspace }, expect: { error: "repo_has_sessions" } },
  { ...forOperation("repo/remove"), title: "refuses an unknown workspace", params: { workspace: ids.missing }, expect: { error: "not_found" } },
  {
    ...forOperation("session/switch_service"),
    title: "cannot switch the service of an archived session",
    params: { session: ids.archivedSession, service: ids.service },
    expect: { error: "archived" },
  },
  { ...forOperation("session/resume"), block: "B6", title: "does not reuse a deleted service", seed: variant("removed_service"), expect: { error: "service_removed" } },
  { ...forOperation("fs/read"), title: "denies a symlink to a protected fixture path", params: { session: ids.session, path: path.privateAlias }, expect: { error: "path_denied" } },
  {
    ...forOperation("fs/write"),
    title: "does not write outside the fixture home",
    params: { request_id: ids.request, session: ids.session, path: path.outside, text: "fixture", base_version: null },
    expect: { error: "read_only_path" },
  },
  {
    ...forOperation("fs/write"),
    title: "refuses to overwrite newer file content",
    params: { request_id: ids.request, session: ids.session, path: path.file, text: "fixture", base_version: "0".repeat(64) },
    expect: { error: "file_changed" },
  },
  { ...forOperation("task/resume"), title: "does not resume a completed one-off task", seed: variant("task_once_done"), expect: { error: "once_done" } },
  { ...forOperation("task/cancel_run"), title: "does not cancel a run that started", params: { run: ids.taskRun }, expect: { error: "run_started" } },
  { ...forOperation("task/preview"), title: "rejects an unknown time zone", params: { rule, timezone: "Invalid/Fixture" }, expect: { error: "invalid_rule" } },
  { ...forOperation("plugin/get"), title: "does not find an unknown plugin", params: { plugin: "nobody" }, expect: { error: "not_found" } },
  {
    ...forOperation("plugin/library_add"),
    title: "names an address that is no repository",
    params: { request_id: ids.request, url: "nonsense" },
    expect: { error: "library_unreachable", data: { reason: "bad_address" } },
  },
  { ...forOperation("plugin/install"), title: "refuses a short name in use", params: { request_id: ids.request, source: offered, key: pluginKey }, expect: { error: "name_taken" } },
  {
    ...forOperation("plugin/update"),
    title: "refuses a setting of the wrong kind",
    params: { plugin: ids.plugin, version, settings: { quiet: "yes" } },
    expect: { error: "invalid_settings", data: { field: "quiet" } },
  },
  {
    ...forOperation("plugin/update"),
    title: "returns the current object when the version is stale",
    params: { plugin: ids.plugin, version: version + 5, enabled: false },
    expect: { error: "conflict", data: { current: { id: ids.plugin } } },
  },
  { ...forOperation("plugin/login_answer"), title: "refuses an answer to an earlier step", params: { plugin: ids.plugin, login: ids.pluginLogin, turn: 1, values: {} }, expect: { error: "expired" } },
  {
    ...forOperation("plugin/call_tool"),
    title: "checks the arguments against the tool's schema",
    params: { request_id: ids.request, plugin: ids.plugin, tool: "send", arguments: { text: 1 } },
    expect: { error: "invalid_arguments" },
  },
  { ...forOperation("push/register"), title: "only accepts iOS clients", actor: "owner", expect: { error: "forbidden" } },
];

export const CASES = [
  ...operations.flatMap((op): ContractCase[] => {
    const base = forOperation(op);
    const cases: ContractCase[] = [
      { ...base, title: "accepts valid parameters by an allowed caller", expect: { result: operationFixtures[op].returns ?? {} } },
      { ...base, title: "rejects positional arguments", params: [], expect: { error: "invalid_params" } },
    ];
    const denied = withCallerDenied(op);
    if (denied !== undefined) cases.push(denied);
    if (OPS[op].paged || op === "fs/search") {
      for (const limit of [0, 1.5, PAGE_MAX_LIMIT + 1]) {
        cases.push({ ...base, title: `rejects page size ${limit}`, params: { ...base.params, limit }, expect: { error: "invalid_params" } });
      }
    }
    return cases;
  }),
  {
    ...forOperation("session/list"),
    title: "lists the empty active group",
    seed: variant("empty"),
    expect: { result: { items: [] } },
  },
  {
    ...forOperation("session/list"),
    title: "lists the empty archived group",
    seed: variant("empty"),
    params: { archived: true },
    expect: { result: { items: [] } },
  },
  ...errors,
] satisfies readonly ContractCase[];

/** A feature spanning operations from different milestones is exercised once all of it exists. */
export function caseMilestone(c: ContractCase): Milestone {
  // Continuing a session with a model service needs the service operations (M6), not just `session/resume` (M1).
  if (c.block === "B6" && c.op === "session/resume") return "M6";
  return OPS[c.op].milestone;
}
