// `audit_log` (docs/architecture/tables.md): append-only, written in the same transaction as the state the
// operation changed. Every write and every `forbidden`; reads are not logged, message bodies never are.
import { type AuditEntry, type CoveActor, CoveActorSchema } from "../../../ops/index.js";
import type { SqlRow, SqlRunner } from "../../../platform/db.js";
import { iso, json, text, textOrNull } from "./row.js";

/** One entry as the gateway has it; `at` and `id` come from the injected clock and id source. */
export interface NewAuditEntry {
  readonly id: string;
  readonly at: Date;
  readonly actor: CoveActor;
  /** `_cove/…` or an ABP method. */
  readonly op: string;
  readonly category?: string | undefined;
  readonly session?: string | undefined;
  /** The device, client or task it acted on. */
  readonly target?: string | undefined;
  readonly outcome: "ok" | "error";
  readonly error?: string | undefined;
  readonly request_id?: string | undefined;
}

const COLUMNS = "id, at, actor, op, category, session_id, target, outcome, error_name, request_id";

export async function insertAudit(tx: SqlRunner, entry: NewAuditEntry): Promise<void> {
  await tx.query(
    `insert into audit_log (id, at, actor, op, category, session_id, target, outcome, error_name, request_id)
     values ($1, $2, $3::text::jsonb, $4, $5, $6, $7, $8, $9, $10)`,
    [
      entry.id,
      entry.at.toISOString(),
      JSON.stringify(entry.actor),
      entry.op,
      entry.category ?? null,
      entry.session ?? null,
      entry.target ?? null,
      entry.outcome,
      entry.error ?? null,
      entry.request_id ?? null,
    ],
  );
}

function entry(row: SqlRow): AuditEntry {
  const actor = CoveActorSchema.parse(json(row, "actor"));
  return {
    id: text(row, "id"),
    at: iso(row, "at"),
    actor,
    op: text(row, "op"),
    outcome: textOrNull(row, "outcome") === "error" ? "error" : "ok",
    ...optional("category", row),
    ...optional("session_id", row, "session"),
    ...optional("target", row),
    ...optional("error_name", row, "error"),
    ...optional("request_id", row),
  };
}

function optional(column: string, row: SqlRow, field = column): Record<string, string> {
  const value = textOrNull(row, column);
  return value === null ? {} : { [field]: value };
}

/** The newest entries first, from `before` (an entry id) on. `cove audit` pages with it. */
export async function listAudit(
  db: SqlRunner,
  query: { readonly session?: string | undefined; readonly target?: string | undefined; readonly peersOnly: boolean; readonly before?: string | undefined; readonly limit: number },
): Promise<AuditEntry[]> {
  const params: (string | number)[] = [];
  const where: string[] = [];
  if (query.session !== undefined) {
    params.push(query.session);
    where.push(`session_id = $${params.length}`);
  }
  if (query.target !== undefined) {
    params.push(query.target);
    where.push(`target = $${params.length}`);
  }
  if (query.peersOnly) where.push("actor->>'kind' = 'agent'", "actor->>'session' <> session_id", "outcome = 'ok'");
  if (query.before !== undefined) {
    params.push(query.before);
    where.push(`id < $${params.length}`);
  }
  params.push(query.limit);
  const text = `select ${COLUMNS} from audit_log${where.length > 0 ? ` where ${where.join(" and ")}` : ""} order by id desc limit $${params.length}`;
  return (await db.query(text, params)).rows.map(entry);
}
