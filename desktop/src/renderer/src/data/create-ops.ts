// New-session creation over `_cove/session/create` (docs/architecture/api.md §3.2): the new-session page's target
// as the place (an existing checkout, a new worktree made with the session, a plain directory), the branches the
// new-worktree form picks from, importing a project, dynamic launch config, the worktree a failed start kept
// (`worktree_created_session_failed`), and `result_unknown` reconciliation.

import type { InputPart } from "@agent-bridge/protocol";
import { type CoveWorkspace, type OpParams, type OpResult, type SessionTopic, type TopicRepoInput, type Worktree, WorktreeSchema } from "@cove/backend/ops";
import { isWindowsPlatform, joinPathFor, parentPathFor, samePathFor, type Target } from "../shared";
import { call, PAGE_LIMIT } from "./cove";
import type { HubDataRuntime } from "./hub";
import { CoveError, type DomainLink } from "./link";
import type { IdGenerator } from "./session-actions";
import { branchName, projectName, scoped, targetOfWorkspace } from "./view";

export type CreatePlace = OpParams<"session/create">["place"];
export type CreateSessionResult = OpResult<"session/create">;

/** Joins a directory `base` and child `name` on a node path. */
export function joinNodePath(base: string, name: string, platform?: string): string {
  return joinPathFor(platform, base, name);
}

/** Returns the parent directory of `path`, or null when already at the root. */
export function parentNodePath(path: string, platform?: string): string | null {
  return parentPathFor(platform, path);
}

/** The project a place names on a device: by its id where it has one (two may share a name), else by its name. */
export function workspaceFor(workspaces: Iterable<CoveWorkspace>, device: string, place: { readonly repo: string; readonly project?: string | undefined }): CoveWorkspace | undefined {
  for (const ws of workspaces) if (!ws.home_topic && ws.device === device && (place.project !== undefined ? ws.id === place.project : projectName(ws) === place.repo)) return ws;
  return undefined;
}

/**
 * Where the new-session page's target runs (`_cove/session/create`'s `place`): a checkout by its id, a plain directory
 * by its project, a new worktree with its name and branch (made with the session). Null when the device has no such
 * project or checkout (any more).
 */
export function placeFor(workspaces: Iterable<CoveWorkspace>, device: string, target: Target, platform?: string): CreatePlace | null {
  const ws = workspaceFor(workspaces, device, target);
  if (!ws) return null;
  const { fresh } = target;
  if (fresh) {
    if (ws.kind !== "git") return null;
    const branch = fresh.mode === "new" ? { new: fresh.branch, ...(fresh.base ? { base: fresh.base } : {}) } : { existing: fresh.branch };
    return { new_worktree: { workspace: ws.id, name: fresh.name, branch } };
  }
  if (ws.kind !== "git") return { workspace: ws.id };
  const tree = ws.worktrees.find((wt) => branchName(wt, platform) === target.branch);
  return tree ? { worktree: tree.id } : null;
}

/** Every branch of a git project, in `repo/branches`' order (local ones, then remote ones as `<remote>/<branch>`). */
export async function branchesOp(runtime: HubDataRuntime, hubId: string, workspace: string, { limit = PAGE_LIMIT }: { limit?: number } = {}): Promise<{ branches: string[]; remote: string[] }> {
  const link = runtime.link(hubId);
  if (!link?.ready) throw new CoveError("not_connected");
  const branches: string[] = [];
  const remote: string[] = [];
  let after: string | undefined;
  do {
    const page = await call(link, "repo/branches", { workspace, limit, ...(after === undefined ? {} : { after }) });
    for (const b of page.items) (b.remote === undefined ? branches : remote).push(b.name);
    after = page.next;
  } while (after !== undefined);
  return { branches, remote };
}

export interface BrowseEntry {
  readonly name: string;
  readonly path: string;
  readonly isRepo: boolean;
  /** A project on the device already. */
  readonly imported?: boolean;
}

export interface BrowsePage {
  readonly path: string;
  readonly platform?: string | undefined;
  readonly parent?: string | null;
  readonly imported?: boolean;
  readonly items: readonly BrowseEntry[];
  readonly next?: string;
  readonly drives?: readonly { path: string; imported: boolean }[];
}

/** This PC has rows but no path that can be browsed or imported. */
interface DriveList {
  readonly path: null;
  readonly platform: string | undefined;
  readonly items: readonly BrowseEntry[];
  readonly next?: never;
  readonly imported?: never;
}

interface FolderLevel extends BrowsePage {
  readonly drive?: { path: string; realPath: string };
}

export type BrowseLevel = FolderLevel | DriveList;

/** A mapped drive may resolve to a subdirectory. Remember its letter when returning from a child. */
export function folderLevel(previous: BrowseLevel, requested: string | undefined, page: BrowsePage, append: boolean): FolderLevel {
  const items = append ? [...previous.items, ...page.items] : page.items;
  if (!requested) return { ...page, items };
  const drive = previous.path === null ? { path: requested, realPath: page.path } : previous.drive;
  if (!drive) return { ...page, items };
  const path = samePathFor(page.platform, page.path, drive.realPath) ? drive.path : page.path;
  return { ...page, path, items, drive };
}

/** Keep the initial drive list as folders and subsequent pages replace the current listing. */
export function browseParent(level: BrowseLevel, home: BrowsePage): string | DriveList | null {
  if (level.path === null) return null;
  const { platform, drives } = home;
  const parent = samePathFor(platform, level.path, home.path) ? null : level.parent === undefined ? parentNodePath(level.path, platform) : level.parent;
  if (parent !== null || !isWindowsPlatform(platform) || !drives?.length) return parent;
  return { path: null, platform, items: drives.map(({ path, imported }) => ({ path, name: path, isRepo: false, imported })) };
}

/** Lists directories on a node via `_cove/fs/browse` (starts at home directory when `path` is omitted). */
export async function browseFoldersOp(runtime: HubDataRuntime, hubId: string, deviceId: string, options: { path?: string; after?: string; limit?: number } = {}): Promise<BrowsePage> {
  const link = runtime.link(hubId);
  if (!link?.ready) throw new CoveError("not_connected");
  const platform = runtime.store.getState().domains[hubId]?.data.devices[deviceId]?.platform;
  const res = await call(link, "fs/browse", {
    device: deviceId,
    ...(options.path ? { path: options.path } : {}),
    ...(options.after ? { after: options.after } : {}),
    ...(options.limit ? { limit: options.limit } : {}),
  });
  return {
    path: res.path,
    ...(platform === undefined ? {} : { platform }),
    imported: res.workspace !== undefined,
    items: res.items.map((item) => ({ name: item.name, path: joinNodePath(res.path, item.name, platform), isRepo: item.is_repo, imported: item.workspace !== undefined })),
    ...(res.drives === undefined ? {} : { drives: res.drives.map(({ path, workspace }) => ({ path, imported: workspace !== undefined })) }),
    ...(res.next === undefined ? {} : { next: res.next }),
  };
}

/** Registers a directory or Git repository on a node via `_cove/repo/add` and returns the created workspace. */
export async function addRepoOp(runtime: HubDataRuntime, hubId: string, deviceId: string, path: string, create = false): Promise<CoveWorkspace> {
  const link = runtime.link(hubId);
  if (!link?.ready) throw new CoveError("not_connected");
  const res = await call(link, "repo/add", { device: deviceId, path, ...(create && { create }) });
  if (res.workspace.home_topic) throw new CoveError("topic_home_import");
  return res.workspace;
}

/**
 * Where “Import Project…” finds folders (components §11): one level of a folder (`undefined`: the device's home), and adding
 * one as a project. Keep one per device (its identity reloads the browser).
 */
export interface FolderSource<T> {
  browse(path: string | undefined, after?: string): Promise<BrowsePage>;
  add(path: string, create?: boolean): Promise<T>;
}

/** Browses and imports projects on one device through the hub. */
export function hubFolders(runtime: HubDataRuntime, hubId: string, deviceId: string): FolderSource<Target> {
  return {
    browse: (path, after) => browseFoldersOp(runtime, hubId, deviceId, { ...(path ? { path } : {}), ...(after ? { after } : {}) }),
    add: async (path, create) => targetOfWorkspace(hubId, await addRepoOp(runtime, hubId, deviceId, path, create), runtime.store.getState().domains[hubId]?.data.devices[deviceId]?.platform),
  };
}

const DEFAULT_IDS: IdGenerator = { next: () => crypto.randomUUID() };

/** A chat message already has its outbox id. A terminal command gets an id at creation. */
export function firstInputOf(text: string, uploaded: readonly InputPart[], inputId?: string) {
  const firstParts = [...(text ? [{ type: "text" as const, text }] : []), ...uploaded];
  if (!firstParts.length) return;
  return { firstParts, ...(inputId ? { firstInputId: inputId } : {}) };
}

export interface CreateSessionInput {
  readonly hubId: string;
  readonly device: string;
  readonly agent: string;
  readonly form?: "terminal";
  readonly place: CreatePlace | null;
  readonly config?: Readonly<Record<string, string>>;
  readonly service?: string | null;
  readonly firstInputId?: string;
  readonly firstParts?: readonly InputPart[];
  readonly requestId?: string;
  readonly ids?: IdGenerator;
  /** Opened for a topic: a new one by that name, or as the main session of one in place of `replaces` (the hub's own ids). */
  readonly topic?: { readonly name: string; readonly repos?: TopicRepoInput[] } | { readonly id: string; readonly replaces: string };
}

export type CreateSessionOutcome =
  | { readonly ok: true; readonly scopedId: string; readonly face: "chat" | "terminal"; readonly result: CreateSessionResult; readonly requestId: string; readonly topic?: string }
  | { readonly ok: false; readonly kind: "worktree_created"; readonly worktree: Worktree }
  | { readonly ok: false; readonly kind: "failed"; readonly error: unknown; readonly requestId: string };

/** `session/create`, or what opens a session for a topic: the same with what the topic becomes. */
async function open(link: DomainLink, params: ReturnType<typeof createParams>, topic: CreateSessionInput["topic"]): Promise<CreateSessionResult & { topic?: SessionTopic }> {
  if (topic === undefined) {
    if (!params.place) throw new CoveError("invalid_params");
    return call(link, "session/create", { ...params, place: params.place });
  }
  if ("name" in topic) return call(link, "topic/start", { ...params, topic_name: topic.name, ...(topic.repos && { repos: topic.repos }) });
  return call(link, "topic/replace", { ...params, topic: topic.id, replaces: topic.replaces });
}

function createParams(input: CreateSessionInput, requestId: string, ids: IdGenerator) {
  const config = Object.entries(input.config ?? {}).filter(([, v]) => v !== "");
  return {
    request_id: requestId,
    device: input.device,
    agent: input.agent,
    ...(input.form ? { form: input.form } : {}),
    ...(input.place && { place: input.place }),
    ...(input.service ? { service: input.service } : {}),
    ...(config.length > 0 ? { config: Object.fromEntries(config) } : {}),
    ...(input.firstParts && input.firstParts.length > 0 ? { first_input: { input_id: input.firstInputId ?? ids.next(), parts: [...input.firstParts] } } : {}),
  };
}

/** Opens a session directly on `runtime`; testable in process against MockHub. */
export async function createSessionOp(runtime: HubDataRuntime, input: CreateSessionInput): Promise<CreateSessionOutcome> {
  const link = runtime.link(input.hubId);
  if (!link?.ready) return { ok: false, kind: "failed", error: new CoveError("not_connected"), requestId: input.requestId ?? "" };
  const ids = input.ids ?? DEFAULT_IDS;
  const requestId = input.requestId ?? ids.next();
  try {
    const params = createParams(input, requestId, ids);
    const { topic, ...result } = await link.launches.run(requestId, undefined, () => open(link, params, input.topic));
    const face = input.form === "terminal" ? "terminal" : "chat";
    return { ok: true, scopedId: scoped(input.hubId, result.session.id), face, result, requestId, ...(topic ? { topic: scoped(input.hubId, topic.id) } : {}) };
  } catch (error) {
    if (error instanceof CoveError && error.name === "worktree_created_session_failed") {
      const parsed = WorktreeSchema.safeParse(error.data.worktree);
      if (parsed.success) return { ok: false, kind: "worktree_created", worktree: parsed.data };
    }
    return { ok: false, kind: "failed", error, requestId };
  }
}
