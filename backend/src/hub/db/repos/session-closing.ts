// What closing a removed node's sessions starts from (docs/architecture/sessions.md “Close, archive and resume”): each of its
// sessions that is not closed in the hosted store yet, with its current epoch and summary; the epoch's events are read
// through the store. Store payloads are read back with `JSON.parse` only, as `abp-store/store.ts` writes them.
import type { SessionSummary } from "@agent-bridge/protocol";

import type { SqlRunner } from "../../../platform/db.js";
import type { StoredSession } from "../../devices/removal.js";
import { int, text, textOrNull } from "./row.js";

/** A store payload column, as the store wrote it. */
function decode<T>(payload: string): T {
  return JSON.parse(payload);
}

/** The device's sessions (setup terminals left out) that still run or wait in the hosted store, by id. */
export async function sessionsToClose(db: SqlRunner, device: string): Promise<StoredSession[]> {
  const rows = (
    await db.query(
      `select s.id, coalesce(a.epoch, 0) as epoch, su.summary
       from sessions s
       left join abp_sessions a on a.session = s.id
       left join abp_summaries su on su.session = s.id
       where s.node_device_id = $1 and s.purpose is null
         and ((su.summary::jsonb -> 'state' ->> 'presence') is distinct from 'exited'
           or (su.summary::jsonb ->> 'archived_at') is null
           or exists (select 1 from abp_interactions i where i.session = s.id and i.epoch = a.epoch
             and (i.interaction::jsonb ->> 'state') in ('pending', 'resolving')))
       order by s.id`,
      [device],
    )
  ).rows;
  return rows.map((r) => {
    const summary = textOrNull(r, "summary");
    return { id: text(r, "id"), epoch: int(r, "epoch"), summary: summary === null ? undefined : decode<SessionSummary>(summary) };
  });
}
