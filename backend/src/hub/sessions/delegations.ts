// Snapshot the dispatching turn's return route. Following a live session's creator would
// lose intervening user turns and could loop when two peers delegate to each other.
import * as z from "zod";
import type { CoveActor, OpParams } from "../../ops/index.js";
import type { SqlRunner } from "../../platform/db.js";
import { REPORT_POLL_MS, REPORT_WAIT_MS } from "../../shared/constants.js";
import { insertJob } from "../db/repos/jobs.js";
import { letterDelivery } from "../db/repos/letter.js";
import { first, IDS, idList, json, text, textOrNull } from "../db/repos/row.js";
import { JOB_KINDS } from "../jobs/kinds.js";
import { ok } from "../outcome.js";
import type { SessionDeps } from "./deps.js";
import { waitingPhase } from "./report-phase.js";

export const RouteSchema = z.array(z.array(z.string()).min(1));
export const DelegationSchema = z.object({ input: z.string().optional(), sender: z.string(), turn: z.string().nullable(), route: RouteSchema, wait: z.boolean() });
type Delegation = z.infer<typeof DelegationSchema>;
type Deps = Pick<SessionDeps, "newId" | "clock">;

// Each path starts at the immediate recipient. A repeated path need only be visited once.
export async function turnRoutes(db: SqlRunner, session: string, turn: string, epoch: number) {
  const { rows } = await db.query(
    `select d.route from delegations d where d.session_id=$1 and
 (d.turn_id=$2 or d.input_id in (select abp_projection(item)#>>'{body,input_id}' from abp_items
 where session=$1 and turn=$2 and epoch=$3)) order by d.input_id`,
    [session, turn, epoch],
  );
  const unique = new Map<string, string[]>();
  for (const row of rows) for (const path of RouteSchema.parse(json(row, "route"))) unique.set(JSON.stringify(path), path);
  return [...unique.values()];
}

export async function planDelegation(db: SqlRunner, sender: string, input: string | undefined, report: boolean, wait = false): Promise<Delegation> {
  const current = first((await db.query("select id,epoch from abp_turns where session=$1 order by epoch desc,pos desc,seq_id desc limit 1", [sender])).rows);
  const turn = current ? text(current, "id") : null;
  const parents = current && turn && report ? await turnRoutes(db, sender, turn, Number(current.epoch)) : [];
  const route = report ? (parents.length ? parents : [[]]).map((path) => [sender, ...path]) : [];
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

export async function recordDelegation(tx: SqlRunner, deps: Deps, session: string, plan: Delegation, wake?: { epoch: number; turn: string }) {
  const { input, sender, turn, route, wait } = plan;
  if (!input) return false;
  const now = deps.clock.now();
  const row = first(
    (
      await tx.query(
        `insert into delegations(session_id,input_id,sender,sender_turn,route,wait_until,wake_epoch,turn_id)
 values($1,$2,$3,$4,$5::text::jsonb,$6,$7,$8) on conflict do nothing returning input_id`,
        [session, input, sender, turn, JSON.stringify(route), wait ? new Date(now.getTime() + REPORT_WAIT_MS).toISOString() : null, wake?.epoch ?? null, wake?.turn ?? null],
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

/** A sender that took its own letters back is not told about them. */
export async function takenBack(db: SqlRunner, session: string, sender: string, inputs: readonly string[]) {
  if (inputs.length) await db.query(`update delegations set finished=true where session_id=$2 and sender=$3 and input_id in ${IDS}`, [idList(inputs), session, sender]);
}

// Acknowledging a question never consumes the eventual result. A receipt can win the
// outbox key even if the polling job has yet to see this turn.
async function acknowledge(db: SessionDeps["db"], { session, id, recipient, turn, phase }: { session: string; id: string; recipient: string; turn: string; phase: string }) {
  await db.transaction(async (tx) => {
    const row = first(
      (
        await tx.query(
          `insert into turn_reports(session_id,turn_id,recipient,phase,owner_id,body,sent)
 values($1,$2,$3,$4,$5,'',true) on conflict(session_id,turn_id,recipient,phase)
 do update set sent=true where not turn_reports.sent returning input_id,target`,
          [session, turn, recipient, phase, id],
        )
      ).rows,
    );
    if (row?.input_id && row.target) await tx.query("delete from delegations where session_id=$1 and input_id=$2", [text(row, "target"), text(row, "input_id")]);
    await tx.query("update delegations set wait_until=null,turn_id=$3 where session_id=$1 and input_id=$2", [session, id, turn]);
  });
}

export async function reportWait(deps: Pick<SessionDeps, "db" | "clock">, actor: CoveActor, p: OpParams<"session/report_wait">) {
  if (actor.kind !== "agent") return ok({ result: {} });
  const { session, input_id, received } = p;
  const key = [session, actor.session, input_id ?? null];
  const filter = `session_id=$1 and ($3::text is null or input_id=$3)
 and exists(select 1 from jsonb_array_elements(route) as r where r->>0=$2)`;
  if (!received) {
    await deps.db.query(
      `update delegations set wait_until=$4 where ${filter} and (not finished or exists
 (select 1 from turn_reports r where r.session_id=$1 and r.recipient=$2 and (r.owner_id=delegations.input_id or r.turn_id=delegations.turn_id) and not r.sent))`,
      [...key, new Date(deps.clock.now().getTime() + REPORT_WAIT_MS).toISOString()],
    );
    return ok({ result: {} });
  }
  const { rows } = await deps.db.query(`select input_id,turn_id from delegations where ${filter} and wait_until is not null`, key);
  for (const row of rows) {
    const id = text(row, "input_id");
    const delivery = await letterDelivery(deps.db, session, id);
    const turn = textOrNull(row, "turn_id") ?? delivery?.turn?.id ?? (delivery?.input.state === "failed" ? "input/" + id : undefined);
    if (!turn || (turn !== received && !(input_id === id && received === id))) continue;
    const phase = p.phase ?? (delivery?.turn?.status === "running" ? await waitingPhase(deps.db, session, turn) : "final");
    if (phase) await acknowledge(deps.db, { session, id, recipient: actor.session, turn, phase });
  }
  return ok({ result: {} });
}
