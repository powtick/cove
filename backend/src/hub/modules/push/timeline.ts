// How notifications read the sessions' events. With the module off they are still read: what happens meanwhile is
// not told once it is on again.
import type { SqlDatabase } from "../../../platform/db.js";
import { retire } from "../../db/repos/notifications.js";
import { pageNotices } from "../../notices/page.js";
import type { SessionReader } from "../../sessions/follower.js";
import type { PushCoordinator } from "./coordinator.js";

export function pushReader(db: SqlDatabase, push: PushCoordinator | undefined, domain: string): SessionReader {
  if (push) return { name: "notify", waitsForSummary: true, page: (session, epoch, seq, events) => push.page(session, epoch, seq, events) };
  return {
    name: "notify",
    waitsForSummary: false,
    page: async (session, epoch, seq, events) => {
      const keys = pageNotices(domain, events)
        .filter((n) => !n.closed || n.kind !== "error")
        .map((n) => n.key);
      await db.transaction(async (tx) => {
        await tx.query("update sessions set notify_epoch=$2,notify_seq=$3 where id=$1", [session, epoch, seq]);
        await retire(tx, session, keys);
      });
    },
  };
}

/** At a start with the module off: what was told is taken back, and nothing waits to be sent. */
export async function withdrawAll(db: SqlDatabase, now: Date): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.query("update notifications set state='withdrawn',withdrawn_at=$1,updated_at=$1 where state='posted'", [now.toISOString()]);
    await tx.query("delete from jobs where kind in ('push_send','push_withdraw','push_escalate','cleanup_notifications')");
  });
}
