// The row lives until a tool has a result. Only a transition out of pending permits execution.
import { JsonObjectSchema } from "@agent-bridge/protocol";
import * as z from "zod";
import { PluginApprovalResultSchema, PluginToolSchema } from "../../../ops/index.js";
import type { SqlRunner } from "../../../platform/db.js";
import { json, text } from "./row.js";

const Frozen = z.object({
  plugin: z.string(),
  folder: z.string(),
  account: z.string().nullable(),
  name: z.string(),
  arguments: JsonObjectSchema,
  caller: JsonObjectSchema,
  tool: PluginToolSchema,
  card: PluginApprovalResultSchema,
});
export type FrozenCall = z.infer<typeof Frozen>;

export async function saveApproval(tx: SqlRunner, id: string, call: FrozenCall, now: Date, expires: Date): Promise<void> {
  await tx.query("insert into plugin_approvals (id,snapshot,state,expires_at,created_at,updated_at) values ($1,$2::text::jsonb,'pending',$3,$4,$4)", [
    id,
    JSON.stringify(call),
    expires.toISOString(),
    now.toISOString(),
  ]);
}

export async function pendingApproval(db: SqlRunner, id: string, now: Date, claim: boolean): Promise<FrozenCall | undefined> {
  const where = "where id=$1 and state='pending' and expires_at>$2";
  const { rows } = await db.query(claim ? `update plugin_approvals set state='running',updated_at=$2 ${where} returning snapshot` : `select snapshot from plugin_approvals ${where}`, [
    id,
    now.toISOString(),
  ]);
  return rows[0] && Frozen.parse(json(rows[0], "snapshot"));
}

export async function finishApproval(tx: SqlRunner, id: string): Promise<boolean> {
  return (await tx.query("delete from plugin_approvals where id=$1 and state='running'", [id])).count === 1;
}

export async function staleApprovals(db: SqlRunner, now: Date, restart: boolean) {
  const { rows } = restart
    ? await db.query("select id,snapshot from plugin_approvals where state='running'")
    : await db.query("update plugin_approvals set state='running',updated_at=$1 where state='pending' and expires_at<=$1 returning id,snapshot", [now.toISOString()]);
  // Decode inside the per-request recovery boundary. A bad snapshot must not hide the rest of the batch.
  return rows.map((row) => ({ id: text(row, "id"), read: () => Frozen.parse(json(row, "snapshot")) }));
}
