// `_cove/session/list` and `_cove/session/mark_seen` (docs/architecture/api.md §3.2, §4.1): the session list is the
// gateway's own view — ABP's `sessions/list` is refused on client connections — built from the `sessions` rows, the
// ABP summaries in the hosted store, and how far the user has seen each one.
import { backgroundSummary } from "../../ops/background.js";
import type { CoveActor, CoveSession, OpParams, OpResult } from "../../ops/index.js";
import { pageToken, readPageToken } from "../../ops/page-token.js";
import { type ReportedWorkspace, workspaceForCheckout } from "../../ops/types/checkout.js";
import type { SqlRunner } from "../../platform/db.js";
import { PAGE_DEFAULT_LIMIT } from "../../shared/constants.js";
import { sessionsWaiting } from "../db/abp-store/background.js";
import { getDevice } from "../db/repos/devices.js";
import { listSessions, markSeen, type SessionListRow } from "../db/repos/sessions.js";
import { workspacesOf } from "../db/repos/workspaces.js";
import { type Outcome, ok, refuse } from "../outcome.js";
import { recordedCheckout } from "../sessions/checkout.js";
import type { Handled, HandlerDeps } from "./context.js";

/** The list entries of these rows, in the same order: one query per device on the page. */
export async function sessionViews(db: SqlRunner, rows: readonly SessionListRow[]): Promise<CoveSession[]> {
  const devices = [...new Set(rows.filter((r) => r.worktree_id !== null).map((r) => r.device))];
  const workspaces = new Map<string, ReportedWorkspace[]>();
  const platforms = new Map<string, string>();
  for (const device of devices) {
    workspaces.set(device, await workspacesOf(db, device));
    platforms.set(device, (await getDevice(db, device))?.platform ?? "linux");
  }
  const waiting = await sessionsWaiting(
    db,
    rows.filter((r) => r.summary.pending_interactions && (r.summary.state.subagents?.length || r.summary.state.background)).map((r) => r.id),
  );
  return rows.map((row) => sessionView(row, workspaces.get(row.device) ?? [], waiting.has(row.id), platforms.get(row.device) ?? "linux"));
}

function sessionView(row: SessionListRow, workspaces: readonly ReportedWorkspace[], waiting: boolean, platform: string): CoveSession {
  const background = backgroundSummary(row.summary.state, waiting);
  const view: CoveSession = {
    summary: row.summary,
    home_topic: row.home_topic,
    home_name: row.home_name,
    ...(background && { background }),
    device: row.device,
    created_by: row.created_by,
    branch_gone: false,
    opened_at: row.opened_at,
  };
  if (row.service_id !== null) view.service = row.service_id;
  if (row.pending_switch !== undefined) view.pending_switch = row.pending_switch;
  if (row.created_by.kind === "task") view.origin = { task: row.created_by.task, run: row.created_by.run };
  if (row.archived_at !== null) view.archived_at = row.archived_at;
  if (row.seen_at !== null) view.seen_at = row.seen_at;
  if (row.topic_id !== null) view.topic = row.topic_id;
  if (row.replaced_by !== null) view.replaced_by = row.replaced_by;
  if (row.worktree_id !== null) {
    const worktree = workspaces.flatMap((w) => w.worktrees).find((w) => w.id === row.worktree_id);
    const original = recordedCheckout(row.summary);
    const place = original ?? worktree;
    if (place) view.worktree = { id: row.worktree_id, path: place.path, ...(place.branch === undefined ? {} : { branch: place.branch }) };
    const refs = original && workspaceForCheckout(workspaces, original, platform)?.local_branches;
    const branch = original?.branch;
    view.branch_gone = branch !== undefined && refs !== undefined ? !refs.includes(branch) : !original && worktree === undefined;
  }
  return view;
}

function pageTime(row: SessionListRow, recent: boolean | undefined, archived: boolean) {
  if (recent) return row.summary.last_activity_at;
  return archived ? (row.archived_at ?? row.opened_at) : row.opened_at;
}

export async function sessionList(deps: HandlerDeps, params: OpParams<"session/list">, actor: CoveActor): Promise<Outcome<Handled<OpResult<"session/list">>>> {
  let by = params.by;
  if (by === "me") {
    if (actor.kind !== "agent") return refuse("invalid_params");
    by = actor.session;
  }
  const archived = params.archived === true && !params.include_archived;
  const searching = params.query !== undefined && params.query.trim() !== "";
  // Read where the stream stands before the rows, so a change between the two is replayed, not lost.
  const cursor = params.after === undefined && !searching ? deps.cursor("sessions") : undefined;
  const after = params.after === undefined ? undefined : readPageToken(params.after, 2);
  if (after === null) return refuse("invalid_params");
  const limit = params.limit ?? PAGE_DEFAULT_LIMIT;
  const rows = await listSessions(deps.db, {
    archived,
    session: params.session,
    includeArchived: params.include_archived,
    recent: params.recent,
    agentsOnly: params.agents_only,
    by,
    query: params.query,
    device: params.device,
    topic: params.topic,
    after: after === undefined ? undefined : { at: after[0] ?? "", id: after[1] ?? "" },
    limit: limit + 1,
  });
  const page = rows.slice(0, limit);
  const items = await sessionViews(deps.db, page);
  const last = page.at(-1);
  const next = rows.length > limit && last !== undefined ? pageToken([pageTime(last, params.recent, archived), last.id]) : undefined;
  return ok({ result: { items, ...(next === undefined ? {} : { next }), ...(cursor === undefined ? {} : { cursor }) } });
}

export async function sessionMarkSeen(deps: HandlerDeps, params: OpParams<"session/mark_seen">): Promise<Outcome<Handled<OpResult<"session/mark_seen">>>> {
  const moved = await markSeen(deps.db, params.session, params.seen_at, deps.clock.now());
  return ok({ result: {}, ...(moved === undefined ? {} : { effects: { sessions: [params.session], seen: { session: params.session, through: moved } } }) });
}
