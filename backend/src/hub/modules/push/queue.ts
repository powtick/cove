import type { SqlRunner } from "../../../platform/db.js";
import { PUSH_ESCALATE_MS } from "../../../shared/constants.js";
import type { JobRow } from "../../db/repos/jobs.js";
import type { NoticeDelivery } from "../../db/repos/notifications.js";
import { IDS, idList } from "../../db/repos/row.js";
import { JOB_KINDS } from "../../jobs/kinds.js";

type PushJobKind = "push_send" | "push_withdraw" | "push_escalate";
interface PushJob {
  kind: PushJobKind;
  dedupe: string;
  params: { key: string; id: string; client: string };
  at: string;
}
const deliveryKey = (key: string, client: string) => `${key}/${client}`;

function jobsFor({ notice: n, clients, desktop }: NoticeDelivery, now: Date): PushJob[] {
  const at = now.toISOString();
  const jobs: PushJob[] = clients
    .filter((r) => r.mobile && (!n.closed || r.attempted || r.previous))
    .map((r) => ({
      kind: n.closed ? JOB_KINDS.push_withdraw : JOB_KINDS.push_send,
      dedupe: deliveryKey(n.key, r.client),
      params: { key: n.key, id: n.id, client: r.client },
      at,
    }));
  if (desktop) jobs.push({ kind: JOB_KINDS.push_escalate, dedupe: n.key, params: { key: n.key, id: n.id, client: desktop }, at: new Date(now.getTime() + PUSH_ESCALATE_MS).toISOString() });
  return jobs;
}

export async function enqueue(tx: SqlRunner, changes: NoticeDelivery[], now: Date, newId: () => string) {
  const at = now.toISOString();
  const jobs = changes.flatMap((c) => jobsFor(c, now));
  if (!jobs.length) return;
  await tx.query(
    `insert into jobs (id,kind,dedupe_key,params,run_at,state,created_at,updated_at)
    select j.job_id,j.kind,j.dedupe,j.params,j.at,'pending',$2,$2 from jsonb_to_recordset($1::text::jsonb) as j(job_id text,kind text,dedupe text,params jsonb,at timestamptz)
    order by j.job_id on conflict(kind,dedupe_key) do nothing`,
    [JSON.stringify(jobs.map((j) => ({ ...j, job_id: newId() }))), at],
  );
}

export async function cancelSends(tx: SqlRunner, changes: NoticeDelivery[]) {
  const escalations = changes.filter((c) => c.notice.closed).map((c) => c.notice.key);
  const sends = changes.flatMap((c) => c.clients.filter((r) => r.mobile).map((r) => deliveryKey(c.notice.key, r.client)));
  if (escalations.length) await tx.query(`delete from jobs where kind='push_escalate' and dedupe_key in ${IDS}`, [idList(escalations)]);
  if (sends.length) await tx.query(`delete from jobs where kind='push_send' and dedupe_key in ${IDS}`, [idList(sends)]);
}

export async function postponeEscalations(db: SqlRunner, client: string, now: Date) {
  await db.query(
    `update jobs set run_at=$2,updated_at=$3 where kind='push_escalate' and state='pending' and run_at<$2
     and dedupe_key in (select notification_key from notification_deliveries where client_id=$1)`,
    [client, new Date(now.getTime() + PUSH_ESCALATE_MS).toISOString(), now.toISOString()],
  );
}

export function jobTarget(job: JobRow) {
  const { key, id, client } = job.params;
  if (typeof key !== "string" || typeof id !== "string" || typeof client !== "string") throw new Error("invalid_push_job");
  return { key, id, client };
}
