// Snapshot the dispatching turn's return route. Following a live session's creator would
// lose intervening user turns and could loop when two peers delegate to each other.
import * as z from "zod";
import type { CoveActor, OpParams } from "../../ops/index.js";
import type { SqlRunner } from "../../platform/db.js";
import { REPORT_POLL_MS, REPORT_WAIT_MS } from "../../shared/constants.js";
import { insertJob } from "../db/repos/jobs.js";
import { letterDelivery } from "../db/repos/letter.js";
import { first, json, text, textOrNull } from "../db/repos/row.js";
import { JOB_KINDS } from "../jobs/kinds.js";
import { ok } from "../outcome.js";
import type { SessionDeps } from "./deps.js";

export const RouteSchema = z.array(z.object({ session: z.string(), turn: z.string().nullable() }));
export const DelegationSchema = z.object({ input: z.string().optional(), sender: z.string(), turn: z.string().nullable(), route: RouteSchema, wait: z.boolean() });
type Delegation = z.infer<typeof DelegationSchema>;
type Deps = Pick<SessionDeps, "newId" | "clock">;

export async function planDelegation(db: SqlRunner, sender: string, input: string | undefined, report: boolean, wait = false): Promise<Delegation> {
  const current = first((await db.query("select id,epoch from abp_turns where session=$1 order by epoch desc,pos desc,seq_id desc limit 1", [sender])).rows);
  const turn = current ? text(current, "id") : null;
  const route: Delegation["route"] = report ? [{ session: sender, turn }] : [];
  if (current && report) {
    const previous = first(
      (
        await db.query(
          `select d.route from abp_items i join delegations d on d.session_id=i.session
   and d.input_id=abp_projection(i.item)#>>'{body,input_id}'
   where i.session=$1 and i.turn=$2 and i.epoch=$3 and jsonb_array_length(d.route)>0
   order by i.pos,i.seq_id limit 1`,
          [sender, turn, Number(current.epoch)],
        )
      ).rows,
    );
    if (previous) route.push(...RouteSchema.parse(json(previous, "route")));
  }
  return { input, sender, turn, route, wait };
}

export async function reportDefault(db: SqlRunner, session: string, sender: string) {
  const row = first(
    (
      await db.query(
        `select coalesce(report_default,true) as enabled from sessions
 where id=$1 and created_by->>'kind'='agent' and created_by->>'session'=$2`,
        [session, sender],
      )
    ).rows,
  );
  return row?.enabled === true;
}

export async function recordDelegation(tx: SqlRunner, deps: Deps, session: string, plan: Delegation) {
  const { input, sender, turn, route, wait } = plan;
  if (!input) return false;
  const now = deps.clock.now();
  const row = first(
    (
      await tx.query(
        `insert into delegations(session_id,input_id,sender,sender_turn,route,wait_until)
 values($1,$2,$3,$4,$5::text::jsonb,$6) on conflict do nothing returning input_id`,
        [session, input, sender, turn, JSON.stringify(route), wait ? new Date(now.getTime() + REPORT_WAIT_MS).toISOString() : null],
      )
    ).rows,
  );
  if (!row) return false;
  await insertJob(
    tx,
    { id: deps.newId(), kind: JOB_KINDS.turn_report, dedupe_key: JSON.stringify([session, input]), params: { session, input }, run_at: new Date(now.getTime() + REPORT_POLL_MS) },
    now,
  );
  return true;
}

async function receivedTurn(db: SqlRunner, session: string, id: string) {
  const delivery = await letterDelivery(db, session, id);
  if (delivery?.input.state === "failed") return "input/" + id;
  return delivery?.turn?.id;
}

// A CLI process may disappear at any time. A renewable lease only becomes a receipt
// after the process prints a result for this exact turn.
export async function reportWait(deps: Pick<SessionDeps, "db" | "clock">, actor: CoveActor, p: OpParams<"session/report_wait">) {
  if (actor.kind === "agent") {
    const { session, input_id, received } = p;
    const key = [session, actor.session, input_id ?? null];
    if (!received) {
      await deps.db.query(
        `update delegations set wait_until=$4 where session_id=$1 and sender=$2 and ($3::text is null or input_id=$3)
    and not received and jsonb_array_length(route)>0 and (not finished or not exists
     (select 1 from turn_reports r where r.session_id=$1 and r.turn_id=delegations.turn_id and r.sent))`,
        [...key, new Date(deps.clock.now().getTime() + REPORT_WAIT_MS).toISOString()],
      );
    } else {
      const { rows } = await deps.db.query(
        `select input_id,turn_id from delegations where session_id=$1 and sender=$2 and ($3::text is null or input_id=$3)
    and not received and wait_until is not null and jsonb_array_length(route)>0`,
        key,
      );
      for (const row of rows) {
        const id = text(row, "input_id");
        const turn = textOrNull(row, "turn_id") ?? (await receivedTurn(deps.db, session, id));
        if (turn && (turn === received || (input_id === id && received === id))) {
          await deps.db.query("update delegations set received=true,turn_id=$3 where session_id=$1 and input_id=$2", [session, id, turn]);
        }
      }
    }
  }
  return ok({ result: {} });
}
