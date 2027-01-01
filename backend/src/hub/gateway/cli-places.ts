// Turn the CLI's device and directory into ordinary params before dispatch through the gateway: the session's place
// for `session/create`, the repository for `repo/branches` and `worktree/create`, the worktree for `worktree/remove`.
import type { JsonObject, JsonValue } from "@agent-bridge/protocol";
import { CliCreateParamsSchema } from "../../ops/cli-create.js";
import { type CliTaskAction, CliTaskCreateParamsSchema, CliTaskUpdateParamsSchema } from "../../ops/cli-task.js";
import { type CliHere, CliRepoBranchesParamsSchema, CliWorktreeCreateParamsSchema, CliWorktreeRemoveParamsSchema } from "../../ops/cli-worktree.js";
import type { NewWorktree, OpParams, Place, TaskAction } from "../../ops/index.js";
import { eventOf, TERMINAL_AGENT } from "../../ops/index.js";
import type { SqlRunner } from "../../platform/db.js";
import { cliLaunchMode } from "../../shared/agent-modes.js";
import { isAbsolutePathFor, pathComparisonKey, relativePathFor } from "../../shared/path-forms.js";
import { RepoDiscoverResultSchema } from "../../shared/schemas/node.js";
import type { CoveWorkspace } from "../../shared/schemas/workspace.js";
import { getDevice } from "../db/repos/devices.js";
import { nodeDeviceByRef } from "../db/repos/nodes.js";
import { resolveSessionRef } from "../db/repos/session-names.js";
import { getTask } from "../db/repos/tasks.js";
import { findWorktree, workspacesOf, worktreeDevice } from "../db/repos/workspaces.js";
import { jsonObject, type NodeDeps } from "../handlers/context.js";
import { forwardToNode } from "../handlers/worktrees.js";
import { type Outcome, ok, refuse } from "../outcome.js";
import { resolveProviderRef } from "../services/repo.js";
import { namedTopic, triggerRefs } from "./cli-events.js";
import { deviceOf, type Principal } from "./policy/principal.js";

interface Root {
  root: string;
  workspace: CoveWorkspace;
  worktree?: string;
}

interface Directory extends Root {
  subdir: string;
}

function platformOf(db: SqlRunner, device: string): Promise<string> {
  return getDevice(db, device).then((row) => row?.platform ?? "linux");
}

/** Nested repositories and linked checkouts belong to the closest registered root, in the device's path syntax. */
function closestDirectory(workspaces: readonly CoveWorkspace[], cwd: string, platform: string): Directory | undefined {
  let closest: Directory | undefined;
  let closestLength = -1;
  for (const workspace of workspaces) {
    const roots: Root[] = workspace.kind === "dir" ? [{ root: workspace.path, workspace }] : workspace.worktrees.map((wt) => ({ root: wt.path, workspace, worktree: wt.id }));
    for (const root of roots) {
      const subdir = relativePathFor(platform, root.root, cwd);
      if (subdir === undefined) continue;
      const length = pathComparisonKey(platform, root.root).length;
      if (closest === undefined || length > closestLength) {
        closest = { ...root, subdir };
        closestLength = length;
      }
    }
  }
  return closest;
}

type WantedWorktree = Omit<NewWorktree, "workspace">;

/** A plain directory has no branches and no worktrees but itself; Cove does not `git init` it. */
function notARepo(dir: Directory): Outcome<never> {
  return refuse("not_a_repo", { message: `${dir.workspace.path} is not a git repository, so it has no branches or worktrees` });
}

/** A new worktree in the directory's repository; a new branch is based on the directory's branch unless named. */
function newWorktreeIn(dir: Directory, wanted: WantedWorktree): Outcome<NewWorktree> {
  if (dir.workspace.kind !== "git") return notARepo(dir);
  const branch = wanted.branch ?? {};
  const here = dir.workspace.worktrees.find((wt) => wt.id === dir.worktree)?.branch;
  // A detached checkout has no branch: the node bases it on the repository's current branch.
  if ("existing" in branch || branch.base !== undefined || here === undefined) return ok({ ...wanted, workspace: dir.workspace.id });
  return ok({ ...wanted, workspace: dir.workspace.id, branch: { ...branch, base: here } });
}

/** A worktree of the directory's repository, by id or name. */
function worktreeIn(dir: Directory, ref: string): Outcome<string> {
  if (dir.workspace.kind !== "git") return notARepo(dir);
  const byId = dir.workspace.worktrees.find((wt) => wt.id === ref);
  if (byId !== undefined) return ok(byId.id);
  const named = dir.workspace.worktrees.filter((wt) => wt.name === ref);
  if (named.length > 1) return refuse("conflict", { message: "Several worktrees in this repository share that name. Use the worktree ID." });
  return named[0] === undefined ? refuse("not_found") : ok(named[0].id);
}

function placeAt(dir: Directory, where: { readonly worktree?: string | undefined; readonly new_worktree?: WantedWorktree | undefined }): Outcome<{ place: Place; subdir?: string }> {
  if (where.new_worktree !== undefined) {
    const made = newWorktreeIn(dir, where.new_worktree);
    return made.ok ? ok({ place: { new_worktree: made.value } }) : made;
  }
  if (where.worktree !== undefined) {
    const found = worktreeIn(dir, where.worktree);
    return found.ok ? ok({ place: { worktree: found.value } }) : found;
  }
  const place: Place = dir.worktree !== undefined ? { worktree: dir.worktree } : { workspace: dir.workspace.id };
  return ok({ place, ...(dir.subdir === "" ? {} : { subdir: dir.subdir }) });
}

/** The device the CLI names (`--on`), or the caller's own. */
export async function cliDevice(db: SqlRunner, principal: Principal, target: string | undefined): Promise<string | undefined> {
  return target === undefined ? deviceOf(principal) : nodeDeviceByRef(db, target);
}

/** The directory the CLI runs in on that device: its physical path when the device is the caller's own. */
function cliCwd(principal: Principal, device: string, here: { readonly cwd: string; readonly local_cwd?: string | undefined }): string {
  return device === deviceOf(principal) ? (here.local_cwd ?? here.cwd) : here.cwd;
}

function selectedDirectory(dir: Directory | undefined, here: CliHere): Outcome<Directory> {
  if (!dir) return refuse("not_found");
  if (here.implicit_cwd && dir.workspace.home_topic !== undefined) return refuse("invalid_params", { message: "Choose a project with --cwd. Use --cwd . to work in the topic home." });
  return ok(dir);
}

/** The registered root the CLI's directory is in, on the device it names. */
async function cliDirectory(db: SqlRunner, principal: Principal, here: CliHere): Promise<Outcome<Directory>> {
  const device = await cliDevice(db, principal, here.device);
  if (device === undefined) return refuse("not_found");
  const platform = await platformOf(db, device);
  const cwd = cliCwd(principal, device, here);
  if (!isAbsolutePathFor(platform, cwd)) return refuse("invalid_params");
  const closest = closestDirectory(await workspacesOf(db, device), cwd, platform);
  return selectedDirectory(closest, here);
}

export async function cliCreateParams(deps: NodeDeps & { db: SqlRunner }, principal: Principal, raw: JsonValue): Promise<Outcome<OpParams<"session/create">>> {
  const { db } = deps;
  const parsed = CliCreateParamsSchema.safeParse(raw);
  if (!parsed.success || parsed.data.agent === undefined) return refuse("invalid_params");
  const { device: target, agent, place, ...rest } = parsed.data;
  const mode = cliLaunchMode(agent, rest.config?.mode);
  if (mode !== undefined) rest.config = { ...rest.config, mode };
  if (rest.service !== undefined) rest.service = await resolveProviderRef(db, agent, rest.service);
  const device = await cliDevice(db, principal, target);
  if (device === undefined) return refuse("not_found");
  if (!("cwd" in place)) return ok({ ...rest, device, agent, place });
  if (rest.subdir !== undefined || (place.worktree !== undefined && place.new_worktree !== undefined)) return refuse("invalid_params");
  const cwd = cliCwd(principal, device, place);
  const platform = await platformOf(db, device);
  if (!isAbsolutePathFor(platform, cwd)) return refuse("invalid_params");
  let dir = closestDirectory(await workspacesOf(db, device), cwd, platform);
  if (dir === undefined) {
    const found = await forwardToNode(deps, { device, op: "repo/discover", result: RepoDiscoverResultSchema, params: { cwd } });
    if (!found.ok) return found;
    const registered = found.value.result;
    dir = closestDirectory([registered.workspace], registered.cwd, platform);
  }
  const selected = selectedDirectory(dir, place);
  if (!selected.ok) return selected;
  const where = placeAt(selected.value, place);
  return where.ok ? ok({ ...rest, device, agent, ...where.value }) : where;
}

export async function cliRepoBranchesParams(db: SqlRunner, principal: Principal, raw: JsonValue): Promise<Outcome<OpParams<"repo/branches">>> {
  const parsed = CliRepoBranchesParamsSchema.safeParse(raw);
  if (!parsed.success) return refuse("invalid_params");
  const { device: _device, cwd: _cwd, local_cwd: _local, implicit_cwd: _implicit, ...rest } = parsed.data;
  const dir = await cliDirectory(db, principal, parsed.data);
  return dir.ok ? ok({ ...rest, workspace: dir.value.workspace.id }) : dir;
}

export async function cliWorktreeCreateParams(db: SqlRunner, principal: Principal, raw: JsonValue): Promise<Outcome<OpParams<"worktree/create">>> {
  const parsed = CliWorktreeCreateParamsSchema.safeParse(raw);
  if (!parsed.success) return refuse("invalid_params");
  const { device: _device, cwd: _cwd, local_cwd: _local, implicit_cwd: _implicit, request_id, ...wanted } = parsed.data;
  const dir = await cliDirectory(db, principal, parsed.data);
  if (!dir.ok) return dir;
  const made = newWorktreeIn(dir.value, wanted);
  return made.ok ? ok({ ...made.value, request_id }) : made;
}

/** Exact IDs work outside the repository too. An explicit --on must still match the target. */
export async function cliWorktreeRemoveParams(db: SqlRunner, principal: Principal, raw: JsonValue): Promise<Outcome<OpParams<"worktree/remove">>> {
  const parsed = CliWorktreeRemoveParamsSchema.safeParse(raw);
  if (!parsed.success) return refuse("invalid_params");
  const { device, cwd: _cwd, local_cwd: _local, implicit_cwd: _implicit, ...params } = parsed.data;
  const owner = await worktreeDevice(db, params.worktree);
  if (owner !== undefined) return device === undefined || owner === (await cliDevice(db, principal, device)) ? ok(params) : refuse("not_found");
  const dir = await cliDirectory(db, principal, parsed.data);
  if (!dir.ok) return dir;
  const found = worktreeIn(dir.value, params.worktree);
  return found.ok ? ok({ ...params, worktree: found.value }) : found;
}

/** What a task does, by the CLI's directory: the place, agent and service a `cove create` there would use. */
export async function cliTaskParams(deps: NodeDeps & { db: SqlRunner }, principal: Principal, method: "task/create" | "task/update", raw: JsonObject): Promise<Outcome<object>> {
  const parsed = method === "task/create" ? CliTaskCreateParamsSchema.safeParse(raw) : CliTaskUpdateParamsSchema.safeParse(raw);
  if (!parsed.success) return refuse("invalid_params");
  if ("changes" in parsed.data) {
    const patched = await editTargets(deps.db, parsed.data);
    if (!patched.ok) return patched;
  }
  const holder = "changes" in parsed.data ? parsed.data.changes : parsed.data;
  const trigger = holder.triggers && eventOf(holder.triggers);
  if (trigger) {
    const resolved = await triggerRefs(deps.db, trigger);
    if (!resolved.ok) return resolved;
    holder.triggers = [resolved.value];
  }
  const action = holder.action === undefined ? ok(undefined) : await cliTaskAction(deps, principal, holder.action);
  if (!action.ok) return action;
  const resolved = action.value === undefined ? {} : { action: action.value };
  return ok("changes" in parsed.data ? { ...parsed.data, changes: { ...parsed.data.changes, ...resolved } } : { ...parsed.data, ...resolved });
}

async function cliTaskAction(deps: NodeDeps & { db: SqlRunner }, principal: Principal, action: CliTaskAction): Promise<Outcome<TaskAction>> {
  if (action.kind === "send") {
    return taskTarget(deps.db, action);
  }
  if (!("place" in action)) return ok(action);
  const { kind, prompt, attachments, form, ...launch } = action;
  const made = await cliCreateParams(deps, principal, jsonObject({ request_id: "task", ...launch }));
  if (!made.ok) return made;
  const { device, agent, place, subdir, service, config } = made.value;
  const tree = "worktree" in place ? await findWorktree(deps.db, device, place.worktree) : undefined;
  if ("worktree" in place && !tree) return refuse("not_found");
  const workspace = tree?.workspace.id ?? ("workspace" in place ? place.workspace : "new_worktree" in place ? place.new_worktree.workspace : "");
  return ok({
    kind,
    device,
    agent,
    workspace,
    ...(tree && { worktree: tree.worktree.id }),
    new_worktree: "new_worktree" in place,
    ...(form !== undefined && { form }),
    ...(subdir !== undefined && { subdir }),
    ...(service !== undefined && { service }),
    config: config ?? {},
    prompt,
    attachments,
  });
}

async function taskTarget(db: SqlRunner, action: Extract<CliTaskAction, { kind: "send" }>): Promise<Outcome<TaskAction>> {
  if (action.topic) {
    const resolved = await namedTopic(db, action.topic);
    return resolved.ok ? ok({ ...action, topic: resolved.value.id, session: resolved.value.main_session }) : resolved;
  }
  const session = await resolveSessionRef(db, action.session);
  return session.ok ? ok({ ...action, session: session.value }) : session;
}

async function editTargets(db: SqlRunner, edit: ReturnType<typeof CliTaskUpdateParamsSchema.parse>): Promise<Outcome<void>> {
  if (!edit.topic && !edit.sources) return ok(undefined);
  const current = await getTask(db, edit.task);
  if (!current) return refuse("not_found");
  if (edit.sources) {
    const filter = eventOf(current.triggers);
    if (!filter || edit.changes.triggers) return refuse("invalid_params", { message: "Use --source with a plugin event trigger." });
    edit.changes.triggers = [{ ...filter, sources: edit.sources.map((id) => ({ id, name: id })) }];
    delete edit.sources;
  }
  if (edit.topic) {
    if ((current.action.kind === "create" && current.action.agent === TERMINAL_AGENT) || edit.changes.action) return refuse("invalid_params");
    const { prompt, attachments } = current.action;
    edit.changes.action = { kind: "send", topic: edit.topic, session: edit.topic, prompt, attachments };
    delete edit.topic;
  }
  return ok(undefined);
}
