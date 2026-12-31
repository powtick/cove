// Record the return paths with the turn. Replaying a batch or updating the same
// wake cannot schedule a second job, even if the first already sent its result.
import type { StoreWrite } from "@agent-bridge/bridge";
import type { Turn } from "@agent-bridge/protocol";
import type { SqlRunner } from "../../platform/db.js";
import { first, text } from "../db/repos/row.js";
import { recordDelegation, turnRoutes } from "./delegations.js";
import type { StartDeps } from "./started.js";
import { starterOf, turnMessages } from "./starter.js";

async function inherit(tx: SqlRunner, deps: StartDeps, session: string, epoch: number, turn: Turn) {
  const messages = await turnMessages(tx, session, epoch, [turn.id]);
  if (starterOf(turn, messages.get(turn.id) ?? []) !== "wake") return false;
  const previous = first((await tx.query(`select id from abp_turns where session=$1 and epoch=$2 and pos<$3 order by pos desc,seq_id desc limit 1`, [session, epoch, turn.pos])).rows);
  if (!previous) return false;
  const route = await turnRoutes(tx, session, text(previous, "id"), epoch);
  const sender = route[0]?.[0];
  if (!sender) return false;
  return recordDelegation(tx, deps, session, { input: `wake/${epoch}/${turn.id}`, sender, turn: null, route, wait: false }, { epoch, turn: turn.id });
}

export async function recordWakes(tx: SqlRunner, deps: StartDeps, session: string, writes: readonly StoreWrite[]) {
  let created = false;
  for (const w of writes) {
    if (w.type !== "store_turn" || (!w.turn.wake && w.turn.initiator.kind !== "system")) continue;
    if (await inherit(tx, deps, session, w.epoch, w.turn)) created = true;
  }
  return created ? deps.wakeJobs : undefined;
}
