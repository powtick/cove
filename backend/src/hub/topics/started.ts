// A session opened for a topic (`topic/start`, `topic/replace`): what the topic becomes is written in the transaction
// that records the session, whichever way the session is heard of first (sessions/started.ts). The intent travels in
// the launch's stamp, so a reply that never comes loses nothing.
import * as z from "zod";

import { type OpResult, TopicRepoSchema } from "../../ops/index.js";
import { Id } from "../../ops/types/common.js";
import type { SqlRunner } from "../../platform/db.js";
import { insertJob } from "../db/repos/jobs.js";
import { getTopic, insertTopic, lockTopic, setMainSession, setSuccessor } from "../db/repos/topics.js";
import { type Effects, jsonObject } from "../handlers/context.js";
import { JOB_KINDS } from "../jobs/kinds.js";
import { type Outcome, ok, refuse } from "../outcome.js";
import { recordHome } from "./home.js";
import { saveRepos } from "./repos.js";
import { topicViews } from "./view.js";

const home = z.object({ device: Id, workspace: Id, path: Id }).optional();
export const TopicIntentSchema = z.union([
  z.object({ start: Id, home, repos: TopicRepoSchema.array().optional(), name: z.string().min(1) }).describe("`topic/start`: the topic's own id and name."),
  z.object({ replace: Id, replaces: Id, home }).describe("`topic/replace`: the topic and the main session it had."),
]);
export type TopicIntent = z.infer<typeof TopicIntentSchema>;

const topicOfIntent = (intent: TopicIntent): string => ("start" in intent ? intent.start : intent.replace);

/** What to push and start once the session is recorded. */
export function topicEffects(intent: TopicIntent): Effects {
  return { topics: [topicOfIntent(intent)], ...(intent.home && { homeNames: [topicOfIntent(intent)] }), jobs: true, ...("replace" in intent && { sessions: [intent.replaces] }) };
}

interface Ports {
  readonly newId: () => string;
}

/** Closes the session in the background, now and until it is closed. */
export async function closeLater(tx: SqlRunner, deps: Ports, session: string, now: Date): Promise<void> {
  await insertJob(tx, { id: deps.newId(), kind: JOB_KINDS.topic_close, dedupe_key: session, params: { session }, run_at: now }, now);
}

/**
 * Before the session's row is written: the topic it is in, undefined when the topic was dissolved meanwhile. The
 * main session only changes while it still is the one that was to be replaced.
 */
export async function enterTopic(tx: SqlRunner, intent: TopicIntent, session: string, now: Date): Promise<string | undefined> {
  if ("start" in intent) {
    await insertTopic(tx, { id: intent.start, name: intent.name, main_session: session }, now);
    if (intent.repos?.length) await saveRepos(tx, intent.start, intent.repos);
    if (intent.home) await recordHome(tx, intent.start, intent.home);
    return intent.start;
  }
  const topic = await lockTopic(tx, intent.replace);
  if (topic?.main_session === intent.replaces) {
    await setMainSession(tx, topic.id, session, now);
    if (intent.home) await recordHome(tx, topic.id, intent.home);
  }
  return topic?.id;
}

/** After it: the one it took over from says so, and is closed. */
export async function leaveMain(tx: SqlRunner, deps: Ports, intent: TopicIntent, session: string, now: Date): Promise<void> {
  if ("start" in intent || (await lockTopic(tx, intent.replace))?.main_session !== session) return;
  await setSuccessor(tx, intent.replaces, session, now);
  await closeLater(tx, deps, intent.replaces, now);
  if (!intent.home) await insertJob(tx, { id: deps.newId(), kind: JOB_KINDS.topic_home, dedupe_key: session, params: { topic: intent.replace }, run_at: now }, now);
}

/** What `topic/start` or `topic/replace` answers, by what the topic is now: another device may have been faster. */
export async function topicOutcome(db: SqlRunner, intent: TopicIntent, result: OpResult<"session/create">): Promise<Outcome<OpResult<"topic/start">>> {
  const row = await getTopic(db, topicOfIntent(intent));
  const [topic] = await topicViews(db, row ? [row] : []);
  if (topic?.main_session === result.session.id) return ok({ ...result, topic });
  return topic ? refuse("conflict", { current: jsonObject(topic), session: result.session.id }) : refuse("not_found");
}
