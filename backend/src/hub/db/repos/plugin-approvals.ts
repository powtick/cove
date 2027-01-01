// The row lives until a tool has a result. Only a transition out of pending permits execution.
import { JsonObjectSchema } from "@agent-bridge/protocol";
import * as z from "zod";
import { PluginApprovalResultSchema, PluginToolSchema } from "../../../ops/index.js";
import type { SqlRunner } from "../../../platform/db.js";
import { json, text } from "./row.js";

const FileSnapshot = z.object({ ref: z.string().regex(/^[0-9a-f]{64}$/), name: z.string(), size: z.int().nonnegative(), type: z.string(), digest: z.string() });
export type FileSnapshot = z.infer<typeof FileSnapshot>;

const Frozen = z.object({
  files: z.array(FileSnapshot).optional(),
  plugin: z.string(),
  folder: z.string(),
  account: z.string().nullable(),
  runtime: z.string().optional(),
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

// A session may close between preview and claim. Read this condition in the same statement as the transition.
const liveOwner = `exists(select 1 from plugins p where p.id=a.snapshot->>'plugin') and
  (a.snapshot#>>'{caller,session}' is null or exists(select 1 from sessions s where s.id=a.snapshot#>>'{caller,session}' and s.archived_at is null))`;
const pendingFiles = `a.state='pending' and a.snapshot ? 'files'`;

export async function pendingApproval(db: SqlRunner, id: string, now: Date, claim: boolean): Promise<FrozenCall | undefined> {
  const where = `where a.id=$1 and state='pending' and expires_at>$2 and (not (a.snapshot ? 'files') or (${liveOwner}))`;
  const { rows } = await db.query(claim ? `update plugin_approvals a set state='running',updated_at=$2 ${where} returning snapshot` : `select snapshot from plugin_approvals a ${where}`, [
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

export async function closedFileApprovals(db: SqlRunner, now: Date) {
  const { rows } = await db.query(
    `update plugin_approvals a set state='running',updated_at=$1
    where ${pendingFiles} and not (${liveOwner}) returning id,snapshot`,
    [now.toISOString()],
  );
  return rows.map((row) => ({ id: text(row, "id"), read: () => Frozen.parse(json(row, "snapshot")) }));
}

/** Read only the file metadata. Neither lookup nor startup needs to deserialize every pending card. */
export async function approvalFiles(db: SqlRunner, now: Date, ref?: string) {
  const match = ref === undefined ? "" : " and a.snapshot->'files' @> $2::text::jsonb";
  const { rows } = await db.query(
    `select a.snapshot->'files' as files from plugin_approvals a
    where ${pendingFiles} and expires_at>$1 and ${liveOwner}${match}`,
    [now.toISOString(), ...(ref === undefined ? [] : [JSON.stringify([{ ref }])])],
  );
  return rows.flatMap((row) => {
    const files = z.array(FileSnapshot).safeParse(json(row, "files"));
    return files.success ? files.data : [];
  });
}

export async function withdrawn(tx: SqlRunner, plugin: string, account: string | undefined, now: Date) {
  const { rows } = await tx.query(
    "update plugin_approvals set state='running',updated_at=$3 where state='pending' and snapshot->>'plugin'=$1 and ($2::text is null or snapshot->>'account'=$2) returning id,snapshot",
    [plugin, account ?? null, now.toISOString()],
  );
  return rows.map((r) => ({ id: text(r, "id"), call: Frozen.parse(json(r, "snapshot")) }));
}
