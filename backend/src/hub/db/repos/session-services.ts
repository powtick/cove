// A session's active service, pending choice and the receipts for prompts that consumed a choice.
import { Id, PendingSwitchSchema, ReportedSwitchReason, type ServiceSwitchReceipt, ServiceSwitchReceiptSchema } from "../../../ops/index.js";
import type { SqlRow, SqlRunner } from "../../../platform/db.js";
import type { ServiceSelection } from "../../sessions/model.js";
import { first, iso, json, text } from "./row.js";

const StoredSwitchResult = ServiceSwitchReceiptSchema.omit({ id: true, at: true, input_id: true }).extend({ reason: ReportedSwitchReason.optional() });
const StoredSelection = PendingSwitchSchema.extend({ model_id: Id.optional() });

function receipt(row: SqlRow): ServiceSwitchReceipt {
  return { id: text(row, "id"), at: iso(row, "created_at"), input_id: text(row, "input_id"), ...StoredSwitchResult.parse(json(row, "result")) };
}

/** An earlier attempt takes precedence over a later choice, even after a restart. */
export async function switchForPrompt(db: SqlRunner, session: string, input: string): Promise<ServiceSelection | ServiceSwitchReceipt | undefined> {
  const { rows } = await db.query(
    `select s.pending_switch, r.id, r.input_id, r.created_at, r.result
     from sessions s left join session_switches r on r.session_id = s.id and r.input_id = $2
     where s.id = $1 and s.purpose is null`,
    [session, input],
  );
  const row = first(rows);
  if (!row) return undefined;
  return row.id == null ? decodePendingSwitch(row) : receipt(row);
}

export async function switchHistory(db: SqlRunner, session: string, before: string | undefined, limit: number): Promise<ServiceSwitchReceipt[]> {
  const { rows } = await db.query(
    `select id, input_id, created_at, result from session_switches
     where session_id = $1 and ($2::text is null or id < $2) order by id desc limit $3`,
    [session, before ?? null, limit],
  );
  return rows.map(receipt);
}

export function decodePendingSwitch(row: Parameters<typeof json>[0]): ServiceSelection | undefined {
  return StoredSelection.safeParse(json(row, "pending_switch")).data;
}

export async function markPendingSwitch(db: SqlRunner, session: string, selection: ServiceSelection, now: Date): Promise<boolean> {
  const result = await db.query("update sessions set pending_switch = $2::text::jsonb, updated_at = $3 where id = $1 and purpose is null and archived_at is null", [
    session,
    JSON.stringify(selection),
    now.toISOString(),
  ]);
  return result.count === 1;
}

/** Both writes belong to the same short transaction. Store only the public selection, never launch settings. */
export async function finishSwitch(tx: SqlRunner, session: string, selection: ServiceSelection, record: ServiceSwitchReceipt): Promise<void> {
  const { id, at, input_id, ...result } = record;
  if (result.outcome === "failed") {
    await tx.query("update sessions set pending_switch = null, updated_at = $2 where id = $1", [session, at]);
  } else {
    await tx.query("update sessions set service_id = $2, model_id=$4, model_effort=$5, pending_switch = null, updated_at = $3 where id = $1", [
      session,
      selection.service,
      at,
      selection.model_id ?? null,
      selection.effort ?? null,
    ]);
  }
  await tx.query("insert into session_switches (id, session_id, input_id, result, created_at, updated_at) values ($1, $2, $3, $4::text::jsonb, $5, $5)", [
    id,
    session,
    input_id,
    JSON.stringify(result),
    at,
  ]);
}
