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
