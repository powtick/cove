// Who set off a turn, and so who is told that it ended (docs/architecture/push.md): what the person asked for is
// told to the person, what another session asked for is that session's to read.
import type { Turn } from "@agent-bridge/protocol";

import { COVE_EXT } from "../../ops/types/session.js";
import type { SqlRunner } from "../../platform/db.js";
import { IDS, idList, text, textOrNull } from "../db/repos/row.js";

/** `wake`: the agent went on by itself, after a background task. `unknown`: nothing on record says. */
export type Starter = "person" | "session" | "task" | "wake" | "unknown";

/** A message the turn took in: who the hub stamped as its author, and how the agent recorded its way in. */
export interface TurnMessage {
  readonly from?: string | null;
  readonly origin?: string | null;
}

export function starterOf(turn: Pick<Turn, "wake" | "initiator" | "ext">, messages: readonly TurnMessage[]): Starter {
  const opening = authorOf(turn.ext);
  // The turn's own stamp speaks for the message that opened it: an agent's record of that message can lack one.
  const authors = messages.map((message, i) => message.from ?? (i === 0 ? opening : undefined) ?? recorded(message.origin));
  // Somebody who joins in on the way waits for the end as well.
  if ([opening, ...authors].includes("device")) return "person";
  const first = opening ?? authors[0];
  if (first === "agent") return "session";
  if (first === "task") return "task";
  return turn.wake || turn.initiator.kind === "system" ? "wake" : "unknown";
}

function authorOf(ext: Turn["ext"]): string | undefined {
  const cove = ext?.[COVE_EXT];
  const from = typeof cove === "object" && cove !== null && !Array.isArray(cove) ? cove.from : undefined;
  const kind = typeof from === "object" && from !== null && !Array.isArray(from) ? from.kind : undefined;
  return typeof kind === "string" ? kind : undefined;
}

/** Without a stamp only what was typed in the terminal is the person's: a missing stamp alone says nothing. */
function recorded(origin: string | null | undefined): string | undefined {
  if (origin === "terminal") return "device";
  return origin === "agent" ? "agent" : undefined;
}

export interface Telling {
  /** It waits in the inbox until the person is done with it. */
  readonly inbox: boolean;
  /** It is announced on the person's devices. */
  readonly ring: boolean;
}

const NOTHING: Telling = { inbox: false, ring: false };

/** Whether a turn's regular end is told. A topic's main session reports for all it sent out, once it has said something. */
export function tellEnd(starter: Starter, { main, replied }: { readonly main: boolean; readonly replied: boolean }): Telling {
  if (starter === "person") return { inbox: true, ring: true };
  // A scheduled task's run tells its own end (schedules/service.ts).
  if (starter === "task" || !main || !replied) return NOTHING;
  return { inbox: true, ring: starter === "session" };
}

/** The messages each of these turns took in from outside, in order. */
export async function turnMessages(db: SqlRunner, session: string, epoch: number, turns: readonly string[]): Promise<Map<string, TurnMessage[]>> {
  const found = new Map<string, TurnMessage[]>(turns.map((turn) => [turn, []]));
  if (turns.length === 0) return found;
  const { rows } = await db.query(
    `select turn, item#>>'{ext,${COVE_EXT},from,kind}' as from_kind, item#>>'{body,origin}' as origin
     from (select turn, pos, seq_id, abp_projection(item) as item from abp_items where session = $2 and epoch = $3 and turn in ${IDS}) i
     where item#>>'{body,type}' = 'user_message' and item->>'parent' is null order by turn, pos, seq_id`,
    [idList(turns), session, epoch],
  );
  for (const row of rows) found.get(text(row, "turn"))?.push({ from: textOrNull(row, "from_kind"), origin: textOrNull(row, "origin") });
  return found;
}
