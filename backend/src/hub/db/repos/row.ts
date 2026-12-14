// Reading columns of a row as `platform/db.ts` gives them: timestamps as `Date`, `bigint` as text, `jsonb` parsed,
// `bytea` as bytes. A column of the wrong kind is a bug, not bad input: it throws. JSON goes in as text cast to
// `jsonb` (`$1::text::jsonb`): a parameter typed `jsonb` would be encoded a second time.
import type { SqlRow } from "../../../platform/db.js";

function fail(column: string, want: string): never {
  throw new Error(`column ${column} is not ${want}`);
}

export function text(row: SqlRow, column: string): string {
  const value = row[column];
  return typeof value === "string" ? value : fail(column, "text");
}

export function textOrNull(row: SqlRow, column: string): string | null {
  return row[column] === null || row[column] === undefined ? null : text(row, column);
}

export function flag(row: SqlRow, column: string): boolean {
  const value = row[column];
  return typeof value === "boolean" ? value : fail(column, "a boolean");
}

export function int(row: SqlRow, column: string): number {
  const value = row[column];
  if (typeof value === "number") return value;
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "string" && /^-?\d+$/.test(value)) return Number(value);
  return fail(column, "an integer");
}

export function intOrNull(row: SqlRow, column: string): number | null {
  return row[column] === null || row[column] === undefined ? null : int(row, column);
}

/** A timestamp as an ISO string (`2026-12-07T03:00:00.000Z`). */
export function iso(row: SqlRow, column: string): string {
  const value = row[column];
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") return new Date(value).toISOString();
  return fail(column, "a timestamp");
}

export function isoOrNull(row: SqlRow, column: string): string | null {
  return row[column] === null || row[column] === undefined ? null : iso(row, column);
}

/** A `jsonb` column; the caller checks its shape with the zod schema of that column. */
export function json(row: SqlRow, column: string): unknown {
  const value = row[column];
  return typeof value === "string" ? JSON.parse(value) : value;
}

/** The first row, if any. */
export function first<Row extends SqlRow>(rows: readonly Row[]): Row | undefined {
  return rows[0];
}

/** `in (…)` over a list of ids passed as one parameter `$1` (see `idList`). */
export const IDS = "(select jsonb_array_elements_text($1::text::jsonb))";

/** The parameter `IDS` reads: the ids as a JSON array. */
export function idList(ids: readonly string[]): string {
  return JSON.stringify(ids);
}
