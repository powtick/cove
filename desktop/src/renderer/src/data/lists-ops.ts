// Archive pagination, real server search, archived-session resume, and project removal over
// `_cove/*` operations (docs/architecture/api.md §3.2, §3.3). Takes `HubDataRuntime` explicitly
// so unit tests drive every path in process against MockHub.

import type { CoveSession, OpParams, OpResult } from "@cove/backend/ops";
import { call } from "./cove";
import type { HubDataRuntime } from "./hub";
import { CoveError } from "./link";
import type { IdGenerator } from "./session-actions";
import { readyLinkFor } from "./session-actions";
import { scoped, unscoped } from "./view";

export type ResumePreviewResult = OpResult<"session/resume_preview">;
export type ResumeOptions = Pick<OpParams<"session/resume">, "location" | "service" | "config">;
export type ResumeResult = OpResult<"session/resume">;

const DEFAULT_IDS: IdGenerator = { next: () => crypto.randomUUID() };

/** Default page size for archive paging and search results. */
export const ARCHIVE_PAGE_LIMIT = 20;

/** Reads one page of archived sessions on a single domain (`_cove/session/list`). */
export async function listArchivedPage(runtime: HubDataRuntime, hubId: string, options: { after?: string; limit?: number } = {}): Promise<{ items: CoveSession[]; next?: string }> {
  const link = runtime.link(hubId);
  if (!link?.ready) throw new CoveError("not_connected");
  const res = await call(link, "session/list", {
    archived: true,
    limit: options.limit ?? ARCHIVE_PAGE_LIMIT,
    ...(options.after === undefined ? {} : { after: options.after }),
  });
  return { items: res.items, ...(res.next === undefined ? {} : { next: res.next }) };
}

/**
 * Searches active and archived sessions concurrently on one domain (`_cove/session/list` with `query`,
 * api.md §3.2).
 */
export async function searchDomainSessions(runtime: HubDataRuntime, hubId: string, query: string, limit = 50): Promise<{ active: CoveSession[]; archived: CoveSession[] }> {
  const link = runtime.link(hubId);
  if (!link?.ready) throw new CoveError("not_connected");
  const trimmed = query.trim();
  if (!trimmed) return { active: [], archived: [] };
  const [activeRes, archivedRes] = await Promise.all([call(link, "session/list", { archived: false, query: trimmed, limit }), call(link, "session/list", { archived: true, query: trimmed, limit })]);
  return { active: activeRes.items, archived: archivedRes.items };
}

/** `_cove/session/resume_preview`: inspects whether resuming requires checkout, location, or service choice. */
export async function previewResumeSession(runtime: HubDataRuntime, sessionKey: string): Promise<ResumePreviewResult> {
  const { id, link } = readyLinkFor(runtime, sessionKey);
  return call(link, "session/resume_preview", { session: id });
}

/** `_cove/session/resume`: resumes an archived session with an idempotent `request_id`. */
export async function resumeArchivedSession(
  runtime: HubDataRuntime,
  sessionKey: string,
  options: ResumeOptions & { requestId?: string; ids?: IdGenerator } = {},
): Promise<{ scopedId: string; requestId: string; result: ResumeResult }> {
  const { hubId, id, link } = readyLinkFor(runtime, sessionKey);
  const requestId = options.requestId ?? (options.ids ?? DEFAULT_IDS).next();
  const result = await link.launches.run(requestId, id, () =>
    call(link, "session/resume", {
      request_id: requestId,
      session: id,
      ...(options.location === undefined ? {} : { location: options.location }),
      ...(options.service === undefined ? {} : { service: options.service }),
      ...(options.config === undefined ? {} : { config: options.config }),
    }),
  );
  return { scopedId: scoped(hubId, result.session.id), requestId, result };
}

/** Only the workspace id goes on the wire. The worktrees subscription owns the list, even if it arrives first. */
export async function removeProject(runtime: HubDataRuntime, machine: string, workspace: string): Promise<void> {
  const device = unscoped(machine);
  if (!device) throw new CoveError("invalid_params");
  const link = runtime.link(device.hub);
  if (!link?.ready) throw new CoveError("not_connected");
  await call(link, "repo/remove", { workspace });
}
