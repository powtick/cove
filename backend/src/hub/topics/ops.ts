// `_cove/topic/*` (docs/architecture/topics.md §4).
import type * as z from "zod";
import type { OPS, OpName, OpParams, OpResult, SessionTopic } from "../../ops/index.js";
import { pageToken, readPageToken } from "../../ops/page-token.js";
import { PAGE_DEFAULT_LIMIT } from "../../shared/constants.js";
import { getNode } from "../db/repos/nodes.js";
import { tasksForTopic } from "../db/repos/tasks.js";
import { deleteTopic, gatherTopic, getTopic, insertTopic, listTopics, lockTopic, openMembers, setTopicName, type TopicRow } from "../db/repos/topics.js";
import { type CallRequest, commitTx, type Handled, type HandlerDeps, jsonObject } from "../handlers/context.js";
import { type Outcome, ok, Refused, refusal, refuse } from "../outcome.js";
import { sessionCreate } from "../sessions/create.js";
import type { SessionCaller, SessionDeps } from "../sessions/deps.js";
import { activeTransfers, backfillHomes, discardHome, ensureHome, optionalHome, replacementHome } from "./home.js";
import { beginMove } from "./moving.js";
import { resolveRepos, saveRepos } from "./repos.js";
import { closeLater, type TopicIntent, topicEffects, topicOutcome } from "./started.js";
import { topicMembers, topicViews } from "./view.js";

type Reply<Op extends OpName> = Promise<Outcome<Handled<OpResult<Op>>>>;
type Read = { db: import("../../platform/db.js").SqlRunner };

async function viewOf(deps: Read, row: TopicRow | undefined): Promise<SessionTopic | undefined> {
  return row && (await topicViews(deps.db, [row]))[0];
}

/** The topic is not what the caller saw: `conflict` with what it is, or `not_found`. */
async function changed(deps: Read, topic: string): Promise<ReturnType<typeof refuse>> {
  const current = await viewOf(deps, await getTopic(deps.db, topic));
  return current ? refuse("conflict", { current: jsonObject(current) }) : refuse("not_found");
}

export async function topicList(deps: HandlerDeps, p: OpParams<"topic/list">): Reply<"topic/list"> {
  const limit = p.limit ?? PAGE_DEFAULT_LIMIT;
  const cursor = deps.cursor("session_topics");
  const after = p.after === undefined ? [] : readPageToken(p.after, p.recent ? 2 : 1);
  if (!after) return refuse("invalid_params");
  const rows = await listTopics(deps.db, p, after, limit + 1);
  const shown = rows.slice(0, limit);
  const last = shown.at(-1);
  return ok({
    result: {
      items: await topicViews(
        deps.db,
        shown.map((row) => row.topic),
      ),
      ...(rows.length > limit && last && { next: pageToken(last.token) }),
      cursor,
    },
  });
}

export async function topicGet(deps: HandlerDeps, p: OpParams<"topic/get">): Reply<"topic/get"> {
  const row = await getTopic(deps.db, p.topic);
  const topic = await viewOf(deps, row);
  if (!row || !topic) return refuse("not_found");
  return ok({ result: { topic, sessions: await topicMembers(deps.db, row) } });
}

type Create = z.output<(typeof OPS)["session/create"]["params"]>;

/** Opens the session with what the topic is to become, then answers with what it did become. */
async function opened(deps: SessionDeps, caller: SessionCaller, params: Create, intent: TopicIntent, request?: CallRequest): Reply<"topic/start"> {
  const started = await sessionCreate(deps, caller, params, request, intent);
  if (!started.ok) return started;
  const { result, effects } = started.value;
  const answer = await topicOutcome(deps.db, intent, result);
  if (!answer.ok) return answer;
  const changes = topicEffects(intent);
  return ok({
    result: answer.value,
    effects: { ...changes, ...("replace" in intent && { tasks: await tasksForTopic(deps.db, intent.replace) }), sessions: [...(effects?.sessions ?? []), ...(changes.sessions ?? [])] },
  });
}

export function topicStart(deps: SessionDeps, caller: SessionCaller, p: z.output<(typeof OPS)["topic/start"]["params"]>, request?: CallRequest): Reply<"topic/start"> {
  const { topic_name: name, place, repos, ...rest } = p;
  return refusal(async () => {
    const node = await getNode(deps.db, p.device);
    if (!node || node.removed_at !== null) return refuse("not_found");
    const list = await resolveRepos(deps.db, repos);
    const start = deps.newId();
    const prepared = place ? await optionalHome(deps, start, name, p.device, "create") : await ensureHome(deps, start, name, p.device, "create");
    const home = prepared?.location;
    const selected = place ?? (home && { workspace: home.workspace });
    if (!selected) return refuse("capability_missing");
    const result = await opened(deps, caller, { ...rest, place: selected }, { start, name, repos: list, home }, request);
    if (!result.ok && home && prepared?.fingerprint && result.error !== "result_unknown") await discardHome(deps, start, home, prepared.fingerprint);
    return result;
  });
}

// One running hub owns a domain. Serialize transfers before touching either copy. The database still
// compares the main session on commit, including when a launch is recovered from a summary.
export async function topicReplace(deps: SessionDeps, caller: SessionCaller, p: z.output<(typeof OPS)["topic/replace"]["params"]>, request?: CallRequest): Reply<"topic/replace"> {
  const { topic, replaces, place, ...rest } = p;
  const active = activeTransfers(deps);
  if (active.has(topic)) return changed(deps, topic);
  const locked = !place || deps.nodes.homes?.(p.device);
  if (locked) active.add(topic);
  try {
    return await refusal(async () => {
      const current = await viewOf(deps, await getTopic(deps.db, topic));
      if (current?.main_session !== replaces) return changed(deps, topic);
      const node = await getNode(deps.db, p.device);
      if (!node || node.removed_at !== null) return refuse("not_found");
      const release = current.home && current.home.device !== p.device && !place ? beginMove(deps.db, replaces, current.home.device) : undefined;
      try {
        const home = await replacementHome(deps, current, p.device, p.request_id, !!place);
        const selected = place ?? (home && { workspace: home.workspace });
        if (!selected) return refuse("capability_missing");
        return await opened(deps, caller, { ...rest, place: selected }, { replace: topic, replaces, home }, request);
      } finally {
        release?.();
      }
    });
  } finally {
    if (locked) active.delete(topic);
  }
}

export function topicCreate(deps: HandlerDeps & SessionDeps, p: z.output<(typeof OPS)["topic/create"]["params"]>): Reply<"topic/create"> {
  return refusal(async () => {
    const id = deps.newId();
    const now = deps.clock.now();
    const repos = await resolveRepos(deps.db, p.repos);
    const joined = await commitTx(deps)(async (tx) => {
      const made = await insertTopic(tx, { id, name: p.name, main_session: p.session }, now);
      if (made && repos.length) await saveRepos(tx, id, repos);
      const sessions = made ? await gatherTopic(tx, id, p.session, now) : undefined;
      if (!sessions) throw new Refused("conflict");
      return sessions;
    }).catch(async (error: unknown) => {
      if (!(error instanceof Refused)) throw error;
      const { rows } = await deps.db.query("select topic_id from sessions where id = $1 and purpose is null", [p.session]);
      const at = rows[0]?.topic_id;
      if (rows.length === 0) throw new Refused("not_found");
      const current = typeof at === "string" ? await viewOf(deps, await getTopic(deps.db, at)) : undefined;
      throw new Refused("conflict", current && { current: jsonObject(current) });
    });
    const device = (await deps.db.query("select node_device_id from sessions where id=$1", [p.session])).rows[0]?.node_device_id;
    if (typeof device === "string" && deps.nodes.homes?.(device)) await backfillHomes(deps, device, id);
    const topic = await viewOf(deps, await getTopic(deps.db, id));
    return topic ? ok({ result: { topic }, effects: { topics: [id], homeNames: [id], sessions: joined } }) : refuse("not_found");
  });
}

export function topicRepos(deps: HandlerDeps, p: OpParams<"topic/repos">): Reply<"topic/repos"> {
  return refusal(async () => {
    const topic = await commitTx(deps)(async (tx) => {
      const row = await lockTopic(tx, p.topic);
      if (!row) throw new Refused("not_found");
      const current = await viewOf({ db: tx }, row);
      if (!current) throw new Refused("not_found");
      if (row.version !== p.version) throw new Refused("conflict", { current: jsonObject(current) });
      const repos = await resolveRepos(tx, p.repos, current.repos);
      await saveRepos(tx, p.topic, repos, deps.clock.now());
      return viewOf({ db: tx }, await getTopic(tx, p.topic));
    });
    return topic ? ok({ result: { topic }, effects: { topics: [p.topic] } }) : refuse("not_found");
  });
}

export async function topicRename(deps: HandlerDeps, p: z.output<(typeof OPS)["topic/rename"]["params"]>): Reply<"topic/rename"> {
  const renamed = await commitTx(deps)((tx) => setTopicName(tx, p.topic, p.name, p.version, deps.clock.now()));
  if (!renamed) return changed(deps, p.topic);
  const sessions = await openMembers(deps.db, p.topic);
  const topic = await viewOf(deps, await getTopic(deps.db, p.topic));
  return topic ? ok({ result: { topic }, effects: { topics: [p.topic], sessions, homeNames: [p.topic] } }) : refuse("not_found");
}

export async function topicDissolve(deps: HandlerDeps, p: OpParams<"topic/dissolve">): Reply<"topic/dissolve"> {
  const left = await commitTx(deps)(async (tx) => {
    const topic = await lockTopic(tx, p.topic);
    if (!topic) return undefined;
    const open = await openMembers(tx, p.topic);
    await deleteTopic(tx, p.topic);
    if (p.close_sessions) {
      const now = deps.clock.now();
      for (const session of [...open.filter((id) => id === topic.main_session), ...open.filter((id) => id !== topic.main_session)]) await closeLater(tx, deps, session, now);
    }
    return open;
  });
  return left ? ok({ result: {}, effects: { topics: [p.topic], sessions: left, jobs: true } }) : refuse("not_found");
}
