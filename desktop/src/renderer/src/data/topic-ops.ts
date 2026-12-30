// What the App asks a hub about topics (docs/architecture/topics.md). Takes `HubDataRuntime` explicitly so unit tests
// drive every operation in process against MockHub. Opening a session for a topic is create-ops.ts.

import { type CoveSession, SessionTopicSchema, type TopicRepoInput } from "@cove/backend/ops";
import type { Topic, TopicRepo } from "../shared";
import { call, PAGE_LIMIT } from "./cove";
import type { HubDataRuntime } from "./hub";
import { CoveError } from "./link";
import { readyLinkFor } from "./session-actions";
import { scoped, topicRepoLimits, topicView, unscoped } from "./view";

/** Every session of a topic, closed ones too, page after page: the session list has only the open ones. */
export async function listTopicSessions(runtime: HubDataRuntime, key: string, limit = PAGE_LIMIT): Promise<CoveSession[]> {
  const { id, link } = readyLinkFor(runtime, key);
  const all: CoveSession[] = [];
  let after: string | undefined;
  do {
    const page = await call(link, "session/list", { topic: id, include_archived: true, limit, ...(after === undefined ? {} : { after }) });
    all.push(...page.items);
    after = page.next;
  } while (after !== undefined);
  return all;
}

/** Makes a topic of a session with all it sent out; returns the topic's key. */
export async function makeTopicOp(runtime: HubDataRuntime, session: string, name: string, repos?: TopicRepoInput[]): Promise<string> {
  const { hubId, id, link } = readyLinkFor(runtime, session);
  const { topic } = await call(link, "topic/create", { session: id, name, ...(repos && { repos }) });
  return scoped(hubId, topic.id);
}

export async function renameTopicOp(runtime: HubDataRuntime, key: string, name: string, version: number): Promise<void> {
  const { id, link } = readyLinkFor(runtime, key);
  await call(link, "topic/rename", { topic: id, name, version });
}

export async function dissolveTopicOp(runtime: HubDataRuntime, key: string, closeSessions: boolean): Promise<void> {
  const { id, link } = readyLinkFor(runtime, key);
  await call(link, "topic/dissolve", { topic: id, close_sessions: closeSessions });
}

/** Keep workspace ids verbatim. Only the device has the window's domain prefix. */
export function repoInputs(repos: readonly TopicRepo[]): TopicRepoInput[] {
  return repos.map(({ device, workspace, note }) => ({ device: unscoped(device)?.id ?? device, workspace, ...(note?.trim() && { note: note.trim() }) }));
}

export const repoKey = (repo: Pick<TopicRepo, "device" | "workspace">) => JSON.stringify([repo.device, repo.workspace]);

/** Reapply only this editor's removals, note edits and additions, preserving the latest order and metadata. */
export function replayRepos(base: readonly TopicRepo[], draft: readonly TopicRepo[], latest: readonly TopicRepo[]): TopicRepo[] {
  const before = new Map(base.map((r) => [repoKey(r), r]));
  const after = new Map(draft.map((r) => [repoKey(r), r]));
  const present = new Set(latest.map(repoKey));
  const merged = latest.flatMap((repo) => {
    const key = repoKey(repo);
    const old = before.get(key);
    const next = after.get(key);
    if (old && !next) return [];
    if (next && next.note !== old?.note) return [{ ...repo, note: next.note }];
    return [repo];
  });
  return merged.concat(draft.filter((r) => !before.has(repoKey(r)) && !present.has(repoKey(r))));
}

/** One automatic retry. A second collision leaves the dialog open with the user's edits intact. */
export async function saveReposOp(runtime: HubDataRuntime, base: Topic, draft: readonly TopicRepo[]): Promise<void> {
  const { hubId, id, link } = readyLinkFor(runtime, base.id);
  const save = (version: number, repos: readonly TopicRepo[]) => call(link, "topic/repos", { topic: id, version, repos: repoInputs(repos) });
  try {
    await save(base.version, draft);
  } catch (error) {
    if (!(error instanceof CoveError) || error.name !== "conflict") throw error;
    const parsed = SessionTopicSchema.safeParse(error.data.current);
    if (!parsed.success || parsed.data.id !== id || parsed.data.version <= base.version) throw error;
    const domain = runtime.store.getState().domains[hubId];
    if (!domain) throw error;
    const current = topicView(hubId, parsed.data, !!topicRepoLimits(domain));
    if (!current.repos) throw error;
    await save(current.version, replayRepos(base.repos ?? [], draft, current.repos));
  }
}
