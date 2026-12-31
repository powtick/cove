// One hub owns a domain. Losing that process also releases its transfer and all local holds.
import type { SqlDatabase } from "../../platform/db.js";
import { Refused } from "../outcome.js";

const holds = new WeakMap<SqlDatabase, Map<string, number>>();

function sessions(db: SqlDatabase) {
  let entries = holds.get(db);
  if (!entries) {
    entries = new Map();
    holds.set(db, entries);
  }
  return entries;
}

// -1 is the exclusive hold. Positive counts are already admitted sends.
export function beginMove(db: SqlDatabase, session: string, device: string) {
  const entries = sessions(db);
  if (entries.has(session)) throw new Refused("topic_home_failed", { device, reason: "source_changed" });
  entries.set(session, -1);
  return () => entries.delete(session);
}

export function admitWrite(db: SqlDatabase, session: string) {
  const entries = sessions(db);
  const n = entries.get(session) ?? 0;
  if (n < 0) return;
  entries.set(session, n + 1);
  return () => {
    const count = entries.get(session);
    if (count && count > 1) entries.set(session, count - 1);
    else entries.delete(session);
  };
}
