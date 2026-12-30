import type { SqlRunner } from "../../platform/db.js";
import { sessionSummary } from "./model.js";

export const REPORT_PREFIX = "report/";

export async function waitingPhase(db: SqlRunner, session: string, turn: string, summary?: Awaited<ReturnType<typeof sessionSummary>>) {
  const current = summary ?? (await sessionSummary(db, session));
  if (!current || (current.state.activity !== "waiting" && !current.pending_interactions)) return;
  const { rows } = await db.query(
    `select id,abp_projection(interaction)->>'occurrence' as occurrence from abp_interactions
 where session=$1 and (turn=$2 or turn is null) and abp_projection(interaction)->>'state'='pending' order by epoch desc,seq_id desc limit 1`,
    [session, turn],
  );
  const card = rows[0];
  return "waiting/" + (card ? JSON.stringify([card.id, card.occurrence]) : current.state.since);
}
