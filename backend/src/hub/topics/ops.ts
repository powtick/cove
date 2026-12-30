// `_cove/topic/*` (docs/architecture/topics.md §4).
import type * as z from "zod";
import type { OPS, OpName, OpParams, OpResult, SessionTopic } from "../../ops/index.js";
import { pageToken, readPageToken } from "../../ops/page-token.js";
import { PAGE_DEFAULT_LIMIT } from "../../shared/constants.js";
import { deleteTopic, gatherTopic, getTopic, insertTopic, listTopics, lockTopic, openMembers, setTopicName, type TopicRow } from "../db/repos/topics.js";
import { type CallRequest, commitTx, type Handled, type HandlerDeps, jsonObject } from "../handlers/context.js";
import { type Outcome, ok, Refused, refusal, refuse } from "../outcome.js";
import { sessionCreate } from "../sessions/create.js";
import type { SessionCaller, SessionDeps } from "../sessions/deps.js";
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
  const after = p.after === undefined ? undefined : readPageToken(p.after, 1)?.[0];
  if (p.after !== undefined && after === undefined) return refuse("invalid_params");
  const rows = await listTopics(deps.db, after, limit + 1);
  const shown = rows.slice(0, limit);
  const last = shown.at(-1);
  return ok({ result: { items: await topicViews(deps.db, shown), ...(rows.length > limit && last && { next: pageToken([last.id]) }), cursor } });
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
  return ok({ result: answer.value, effects: { ...changes, sessions: [...(effects?.sessions ?? []), ...(changes.sessions ?? [])] } });
}

export function topicStart(deps: SessionDeps, caller: SessionCaller, p: z.output<(typeof OPS)["topic/start"]["params"]>, request?: CallRequest): Reply<"topic/start"> {
  const { topic_name: name, place, repos, ...rest } = p;
  if (!place) return Promise.resolve(refuse("capability_missing"));
  const create = { ...rest, place };
  return refusal(async () => opened(deps, caller, create, { start: deps.newId(), name, repos: await resolveRepos(deps.db, repos) }, request));
}

export async function topicReplace(deps: SessionDeps, caller: SessionCaller, p: z.output<(typeof OPS)["topic/replace"]["params"]>, request?: CallRequest): Reply<"topic/replace"> {
  const { topic, replaces, place, ...rest } = p;
  if (!place) return refuse("capability_missing");
  const create = { ...rest, place };
  const now = await getTopic(deps.db, topic);
  if (now?.main_session !== replaces) return changed(deps, topic);
  return opened(deps, caller, create, { replace: topic, replaces }, request);
}

export function topicCreate(deps: HandlerDeps, p: z.output<(typeof OPS)["topic/create"]["params"]>): Reply<"topic/create"> {
  return refusal(async () => {
    const id = deps.newId();
    const now = deps.clock.now();
    const repos = await resolveRepos(deps.db, p.repos);
    const joined = await commitTx(deps)(async (tx) => {
      const made = await insertTopic(tx, { id, name: p.name, main_session: p.session }, now);
      const sessions = made ? await gatherTopic(tx, id, p.session, now) : undefined;
      if (!sessions) throw new Refused("conflict");
      if (repos.length) await saveRepos(tx, id, repos);
      return sessions;
    }).catch(async (error: unknown) => {
      if (!(error instanceof Refused)) throw error;
      const { rows } = await deps.db.query("select topic_id from sessions where id = $1 and purpose is null", [p.session]);
      const at = rows[0]?.topic_id;
      if (rows.length === 0) throw new Refused("not_found");
      const current = typeof at === "string" ? await viewOf(deps, await getTopic(deps.db, at)) : undefined;
      throw new Refused("conflict", current && { current: jsonObject(current) });
    });
    const topic = await viewOf(deps, await getTopic(deps.db, id));
    return topic ? ok({ result: { topic }, effects: { topics: [id], sessions: joined } }) : refuse("not_found");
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
  const topic = await viewOf(deps, await getTopic(deps.db, p.topic));
  return topic ? ok({ result: { topic }, effects: { topics: [p.topic] } }) : refuse("not_found");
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
