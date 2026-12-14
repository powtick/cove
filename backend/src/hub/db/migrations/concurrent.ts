// A failed CREATE INDEX CONCURRENTLY may leave an invalid index. A completed one may
// also survive a crash between the final commit and the ledger insert.
import type { SqlConnection } from "../../../platform/db.js";

const INDEX = /^create\s+(unique\s+)?index\s+concurrently\s+(?:if\s+not\s+exists\s+)?([a-z_][a-z0-9_]*)\s+on\s+(?:public\.)?([a-z_][a-z0-9_]*)\b([^;]+);?$/i;

function parseIndex(sql: string) {
  const statement = sql.replace(/^\s*--.*$/gm, "").trim();
  const match = INDEX.exec(statement);
  const name = match?.[2]?.toLowerCase();
  const table = match?.[3]?.toLowerCase();
  if (!match || !name || !table || !match[4]) throw new Error("no-transaction requires a single named CREATE INDEX CONCURRENTLY");
  return { name, table, unique: !!match[1], definition: match[4], statement };
}

// Let PostgreSQL normalize expressions, opclasses and predicates on an empty copy. A matching
// name alone must never authorize dropping or recording an unrelated index.
async function sameDefinition(db: SqlConnection, index: ReturnType<typeof parseIndex>) {
  return db.transaction(async (tx) => {
    await tx.script(`create temp table migration_probe (like public."${index.table}") on commit drop;
      create ${index.unique ? "unique" : ""} index expected_index on pg_temp.migration_probe ${index.definition}`);
    const result = await tx.query<{ matches: boolean }>(
      `select substring(pg_get_indexdef(to_regclass($1)) from ' USING .*$') =
              substring(pg_get_indexdef('pg_temp.expected_index'::regclass) from ' USING .*$') as matches`,
      [`public.${index.name}`],
    );
    return result.rows[0]?.matches;
  });
}

export async function applyConcurrentIndex(db: SqlConnection, sql: string) {
  const index = parseIndex(sql);
  const result = await db.query<{ valid: boolean; matches: boolean }>(
    `select i.indisvalid as valid, i.indrelid = to_regclass($2) and i.indisunique = $3 as matches
     from pg_class c left join pg_index i on i.indexrelid = c.oid where c.oid = to_regclass($1)`,
    [`public.${index.name}`, `public.${index.table}`, index.unique],
  );
  const existing = result.rows[0];
  if (existing) {
    if (!existing.matches || !(await sameDefinition(db, index))) throw new Error(`unexpected relation named ${index.name}`);
    if (existing.valid) return;
    await db.script(`drop index concurrently public."${index.name}"`);
  }
  await db.script(index.statement);
}
