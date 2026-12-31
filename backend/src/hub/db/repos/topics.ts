// `session_topics` and which sessions are in one (docs/architecture/topics.md §5). A session joins its
// creator's topic as its row is written (session-writes.ts); here a topic is made, changed and read.
import { type OpParams, TERMINAL_AGENT } from "../../../ops/index.js";
import type { SqlRow, SqlRunner } from "../../../platform/db.js";
import { first, IDS, idList, int, iso, text, textOrNull } from "./row.js";

export interface TopicRow {
  readonly id: string;
  readonly name: string;
  readonly main_session: string;
  readonly version: number;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface TopicCounts {
  readonly open: number;
  readonly waiting: number;
  readonly closed: number;
}

const COLUMNS = "id, name, main_session, version, created_at, updated_at";

function topicRow(row: SqlRow): TopicRow {
  return {
    id: text(row, "id"),
    name: text(row, "name"),
    main_session: text(row, "main_session"),
    version: int(row, "version"),
    created_at: iso(row, "created_at"),
    updated_at: iso(row, "updated_at"),
  };
}

export async function getTopic(db: SqlRunner, topic: string): Promise<TopicRow | undefined> {
  const row = first((await db.query(`select ${COLUMNS} from session_topics where id = $1`, [topic])).rows);
  return row && topicRow(row);
}

/** Keeps the row from changing until the transaction ends. */
export async function lockTopic(tx: SqlRunner, topic: string): Promise<TopicRow | undefined> {
  const row = first((await tx.query(`select ${COLUMNS} from session_topics where id = $1 for update`, [topic])).rows);
  return row && topicRow(row);
}

export async function topicsById(db: SqlRunner, ids: readonly string[]): Promise<TopicRow[]> {
  return (await db.query(`select ${COLUMNS} from session_topics where id in ${IDS} order by id`, [idList(ids)])).rows.map(topicRow);
}

/** The destination picker pages by activity across all members. Keep the ordinary topic list in creation order. */
export async function listTopics(db: SqlRunner, p: OpParams<"topic/list">, after: readonly string[], limit: number) {
  if (!p.recent && !p.query && !p.agents_only) {
    const rows = await db.query(`select ${COLUMNS} from session_topics where id > $1 order by id limit $2`, [after[0] ?? "", limit]);
    return rows.rows.map((row) => ({ topic: topicRow(row), token: [text(row, "id")] }));
  }
  const rows = await db.query(
    `with candidates as (
    select t.id,t.name,t.main_session,t.version,t.created_at,t.updated_at,coalesce(m.summary::jsonb #>> '{workspace,repo,name}',m.summary::jsonb #>> '{workspace,name}') as repo,
      (select max(a.last_activity_at) from sessions s join abp_summaries a on a.session=s.id where s.topic_id=t.id) as activity
    from session_topics t join abp_summaries m on m.session=t.main_session
    where ($1::text is null or m.summary::jsonb->'agent'->>'id' <> $1)
  )
  select ${COLUMNS},repo,activity from candidates where (strpos(lower(name),lower($2))>0 or strpos(lower(repo),lower($2))>0)
  and ${p.recent ? "($3::text is null or (activity,id)<($3,$4))" : "($3::text is null or id>$3)"}
  order by ${p.recent ? "activity desc,id desc" : "id"} limit ${p.recent ? "$5" : "$4"}`,
    [p.agents_only ? TERMINAL_AGENT : null, p.query?.trim() ?? "", after[0] ?? null, ...(p.recent ? [after[1] ?? null] : []), limit],
  );
  return rows.rows.map((row) => {
    const repo = textOrNull(row, "repo");
    const topic = { ...topicRow(row), ...(repo && { repo }) };
    return { topic, token: p.recent ? [text(row, "activity"), topic.id] : [topic.id] };
  });
}

/** The topics with this id or name, two at most: enough to know whether the name is somebody's alone. */
export async function topicsNamed(db: SqlRunner, ref: string): Promise<TopicRow[]> {
  return (await db.query(`select ${COLUMNS} from session_topics where id = $1 or name = $1 order by (id = $1) desc, id limit 2`, [ref])).rows.map(topicRow);
}

/** How many sessions each topic has, by what the hosted summaries say now. */
export async function topicCounts(db: SqlRunner, ids: readonly string[]): Promise<Map<string, TopicCounts>> {
  const rows = await db.query(
    `select s.topic_id, count(*) filter (where s.archived_at is null) as open, count(*) filter (where s.archived_at is not null) as closed,
       count(*) filter (where s.archived_at is null and ((su.summary::jsonb -> 'state' ->> 'activity') = 'waiting' or (su.summary::jsonb -> 'state' ->> 'startup_blocked') = 'true')) as waiting
     from sessions s
     left join abp_summaries su on su.session = s.id
     where s.topic_id in ${IDS} and s.purpose is null
     group by s.topic_id`,
    [idList(ids)],
  );
  return new Map(rows.rows.map((row) => [text(row, "topic_id"), { open: int(row, "open"), waiting: int(row, "waiting"), closed: int(row, "closed") }]));
}

/** False when the topic is there already, or the session is the main one of another. */
export async function insertTopic(tx: SqlRunner, topic: Pick<TopicRow, "id" | "name" | "main_session">, now: Date): Promise<boolean> {
  const inserted = await tx.query("insert into session_topics (id, name, main_session, created_at, updated_at) values ($1, $2, $3, $4, $4) on conflict do nothing", [
    topic.id,
    topic.name,
    topic.main_session,
    now.toISOString(),
  ]);
  return inserted.count === 1;
}

export async function setTopicName(tx: SqlRunner, topic: string, name: string, version: number, now: Date): Promise<boolean> {
  const updated = await tx.query("update session_topics set name = $2, version = version + 1, updated_at = $4 where id = $1 and version = $3", [topic, name, version, now.toISOString()]);
  if (updated.count === 1) await tx.query("update topic_homes set name=$2 where topic=$1", [topic, name]);
  return updated.count === 1;
}

export async function setMainSession(tx: SqlRunner, topic: string, session: string, now: Date): Promise<void> {
  await tx.query("update tasks set action=jsonb_set(action,'{session}',to_jsonb($2::text)), version=version+1,updated_at=$3 where action->>'topic'=$1 and action->>'kind'='send'", [
    topic,
    session,
    now.toISOString(),
  ]);
  await tx.query("update session_topics set main_session = $2, version = version + 1, updated_at = $3 where id = $1", [topic, session, now.toISOString()]);
}

/** Its sessions stay, in no topic. */
export async function deleteTopic(tx: SqlRunner, topic: string): Promise<void> {
  await tx.query("delete from session_topics where id = $1", [topic]);
}

/**
 * Puts a session and everything it sent out or took over from into `topic`. What is in another topic already stays
 * there, with what it sent out. A session one of them sends out meanwhile waits for its creator's row, so a pass that
 * finds no more has them all. Returns the open ones; undefined when the session itself is not there or in a topic.
 */
export async function gatherTopic(tx: SqlRunner, topic: string, session: string, now: Date): Promise<string[] | undefined> {
  const at = now.toISOString();
  const own = await tx.query("update sessions set topic_id = $2, updated_at = $3 where id = $1 and topic_id is null and purpose is null returning id, archived_at is null as open", [
    session,
    topic,
    at,
  ]);
  if (own.rows.length === 0) return undefined;
  const joined: SqlRow[] = [...own.rows];
  for (;;) {
    const more = await tx.query(
      `with recursive members (id) as (
         select $1
         union
         select s.id from members m cross join lateral (
           select c.id, c.topic_id from sessions c where c.created_by ->> 'kind' = 'agent' and c.purpose is null and c.created_by ->> 'session' = m.id
           union all
           select r.id, r.topic_id from sessions r where r.replaced_by = m.id
         ) s where s.topic_id is null or s.topic_id = $2
       )
       update sessions set topic_id = $2, updated_at = $3 where id in (select id from members) and topic_id is null
       returning id, archived_at is null as open`,
      [session, topic, at],
    );
    if (more.rows.length === 0) return joined.filter((row) => row.open === true).map((row) => text(row, "id"));
    joined.push(...more.rows);
  }
}

/** The open sessions of a topic, the oldest first. */
export async function openMembers(db: SqlRunner, topic: string): Promise<string[]> {
  return (await db.query("select id from sessions where topic_id = $1 and archived_at is null and purpose is null order by opened_at, id", [topic])).rows.map((row) => text(row, "id"));
}

/** `successor` takes over from `session` and from everyone it had taken over from: what is sent to any of them goes to the last one. */
export async function setSuccessor(tx: SqlRunner, session: string, successor: string, now: Date): Promise<void> {
  await tx.query("update sessions set replaced_by = $2, updated_at = $3 where id = $1 or replaced_by = $1", [session, successor, now.toISOString()]);
}
