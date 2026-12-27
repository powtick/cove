// What a run's result is read from: its turn, the session's summary, and the files its message carries.
import type { InputPart, Turn } from "@agent-bridge/protocol";

import type { TaskAction } from "../../../ops/index.js";
import type { SqlRunner } from "../../../platform/db.js";
import { downloadName, getFile } from "./files.js";
import { first, int, text } from "./row.js";
import type { RunRow } from "./task-runs.js";

/** Turns looked through, the one that names the run before the others. */
const RECENT_TURNS = 20;

export interface RunTurn {
  readonly turn: Turn;
  readonly epoch: number;
  /** The session has begun a later turn. */
  readonly superseded: boolean;
}

/** The turn a run's message started. In a session made for the run it is the first one, whoever its input is matched to. */
export async function runTurn(db: SqlRunner, run: Pick<RunRow, "id" | "session_id" | "turn_id">, created: boolean): Promise<RunTurn | undefined> {
  const { rows } = await db.query(
    `select t.turn, t.epoch from abp_turns t join abp_sessions s on s.session = t.session and s.epoch = t.epoch
     where t.session = $1 order by (t.id = $2 or strpos(t.turn, $3) > 0) desc, t.pos ${created ? "asc" : "desc"}, t.seq_id ${created ? "asc" : "desc"} limit $4`,
    [run.session_id, run.turn_id ?? "", run.id, RECENT_TURNS],
  );
  const turns = rows.map((row) => ({ turn: decodeTurn(text(row, "turn")), epoch: int(row, "epoch") }));
  const own = turns.find(({ turn }) => turn.id === run.turn_id) ?? turns.find(({ turn }) => turn.input === run.id);
  const found = own ?? (created ? turns.find(({ turn }) => turn.wake === undefined && turn.initiator.kind !== "subagent") : undefined);
  return found && { ...found, superseded: turns.some(({ turn }) => turn.pos > found.turn.pos) };
}

/** The store wrote it from a `Turn`; reading it back needs no second check. */
function decodeTurn(json: string): Turn {
  return JSON.parse(json);
}

/** The turn a delivered message became part of. */
export async function turnOfItem(db: SqlRunner, session: string, item: string): Promise<string | undefined> {
  const row = first((await db.query("select turn from abp_items where session = $1 and id = $2 order by epoch desc limit 1", [session, item])).rows);
  return row && text(row, "turn");
}

/** Whether the session has any trace of a message: once it has, its turn or its failure follows. */
export async function messageArrived(db: SqlRunner, session: string, input: string): Promise<boolean> {
  return (await db.query("select 1 from abp_events where session = $1 and strpos(envelope, $2) > 0 limit 1", [session, input])).rows.length > 0;
}

/** What else goes on around a session whose run is over. */
export interface SessionUse {
  readonly archived: boolean;
  /** Somebody wrote in it since the run's message, or a later run did. */
  readonly taken: boolean;
  /** A session its agent opened is still at work, so an answer is on its way. */
  readonly awaited: boolean;
}

/** The user's own messages from the run's turn on. The first message of that turn is the run's, matched to it or not. */
const WRITTEN_SINCE = `
  select 1 from (
    select abp_projection(i.item) as item, i.turn = t.id and row_number() over (partition by i.turn order by i.pos, i.seq_id) = 1 as opening
    from abp_sessions a join abp_turns t on t.session = a.session and t.epoch = a.epoch and t.id = $4
      join abp_items i on i.session = a.session and i.epoch = a.epoch and i.pos >= t.pos
    where a.session = s.id and abp_projection(i.item)#>>'{body,type}' = 'user_message' and abp_projection(i.item)->>'hidden' is distinct from 'true'
  ) m
  where not m.opening and coalesce(m.item#>>'{ext,_cove,from,kind}', m.item#>>'{body,origin}', 'terminal') in ('device', 'client', 'terminal')`;

export async function sessionUse(db: SqlRunner, run: Pick<RunRow, "id" | "created_at" | "turn_id"> & { readonly session_id: string }): Promise<SessionUse> {
  const { rows } = await db.query<{ archived: boolean; taken: boolean; awaited: boolean }>(
    `select s.archived_at is not null as archived,
       exists (select 1 from task_runs r join tasks t on t.id = r.task_id
         where (r.session_id = s.id or (t.session_id = s.id and r.state = 'running')) and (r.created_at, r.id) > ($2::timestamptz, $3)) or exists (${WRITTEN_SINCE}) as taken,
       exists (select 1 from sessions o join abp_summaries su on su.session = o.id
         where o.created_by ->> 'kind' = 'agent' and o.created_by ->> 'session' = s.id and o.purpose is null and o.archived_at is null
           and abp_projection(su.summary)#>>'{state,activity}' in ('working', 'waiting')) as awaited
     from sessions s where s.id = $1`,
    [run.session_id, run.created_at, run.id, run.turn_id],
  );
  return first(rows) ?? { archived: true, taken: false, awaited: false };
}

/** The attachments of a task's message, as parts. One that is gone is left to the send, which refuses it. */
export async function attachmentParts(db: SqlRunner, attachments: TaskAction["attachments"]): Promise<InputPart[]> {
  const parts: InputPart[] = [];
  for (const { ref, as } of attachments) {
    const file = await getFile(db, ref);
    const name = (await downloadName(db, ref)) ?? ref;
    parts.push(as === "image" ? { type: "image", ref, mime: file?.mime ?? "image/png", name } : { type: "attachment", ref, name, ...(file && { mime: file.mime }) });
  }
  return parts;
}
