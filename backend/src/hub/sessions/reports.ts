// One durable job follows each delegated input. The outbox freezes the text
// and ABP input id before sending. A replacement main can take pending mail.

import { type PendingInput, type Turn, TurnSchema } from "@agent-bridge/protocol";
import { letterParts } from "../../ops/letter.js";
import type { SqlRunner } from "../../platform/db.js";
import { REPORT_DRAFT_MS, REPORT_POLL_MS, REPORT_REPLY_CHARS, REPORT_WITHDRAWN_MS } from "../../shared/constants.js";
import type { JobRow } from "../db/repos/jobs.js";
import { letterDelivery, letterReplies } from "../db/repos/letter.js";
import { first, int, json, text } from "../db/repos/row.js";
import { sessionFacts } from "../db/repos/sessions.js";
import { jsonObject } from "../handlers/context.js";
import type { JobOutcome } from "../jobs/runner.js";
import { stampExt } from "../stamp.js";
import { admitWrite } from "../topics/moving.js";
import { RouteSchema, recordDelegation, turnRoutes } from "./delegations.js";
import type { SessionDeps } from "./deps.js";
import { sessionSummary } from "./model.js";
import { REPORT_PREFIX, waitingPhase } from "./report-phase.js";

async function destination(db: SqlRunner, session: string) {
  const seen = new Set<string>();
  while (!seen.has(session)) {
    seen.add(session);
    const target = await sessionFacts(db, session);
    if (!target) return;
    if (!target.replaced_by) return target.archived ? undefined : session;
    session = target.replaced_by;
  }
}

async function resolved({ db, clock }: SessionDeps, session: string, input: string, wake?: { epoch: number; turn: string }) {
  if (wake) {
    const row = first((await db.query("select turn from abp_turns where session=$1 and epoch=$2 and id=$3", [session, wake.epoch, wake.turn])).rows);
    if (!row) return "cancelled" as const;
    return turnResult(db, session, wake.epoch, TurnSchema.parse(json(row, "turn")));
  }
  const delivery = await letterDelivery(db, session, input);
  if (delivery?.turn) return turnResult(db, session, delivery.epoch, delivery.turn);
  if (!delivery && input.startsWith(REPORT_PREFIX)) return;
  const closed = first((await db.query("select archived_at::text as at from sessions where id=$1 and archived_at is not null", [session])).rows);
  return unmatched(session, input, delivery?.input, closed ? text(closed, "at") : undefined, clock.now());
}

/** What became of a letter that no turn is known for. */
function unmatched(session: string, input: string, letter: PendingInput | undefined, closed: string | undefined, now: Date) {
  if (letter?.state === "cancelled") return withdrawn(input, letter, closed !== undefined, now);
  if (letter?.state === "failed" || (closed && !letter)) return { turn: "input/" + input, status: "failed", phase: "final", reply: "The letter did not reach the agent." };
  if (!closed || !letter) return;
  // Nothing tells which turn took the letter, or whether one did. All such letters share one report per closing.
  const reply = `The session closed before Cove could tell what became of a letter you sent. The agent may have handled it. Check with cove read ${session}.`;
  return { turn: "unconfirmed/" + closed, status: "unconfirmed", phase: "final", reply, since: letter.updated_at };
}

/** Someone other than its sender took the letter back: the sender's own is finished in `takenBack`. */
function withdrawn(input: string, letter: PendingInput, closed: boolean, now: Date) {
  // A report went to a sender that is not waiting for an answer to it.
  if (input.startsWith(REPORT_PREFIX)) return "cancelled" as const;
  const age = now.getTime() - Date.parse(letter.updated_at);
  if (age < (closed || letter.returned ? REPORT_WITHDRAWN_MS : REPORT_DRAFT_MS)) return;
  // One stop takes back the whole queue at the same moment.
  const reply = "A letter you sent was taken back before the agent read it, most likely by the user. Any others queued with it were taken back too. Check with the user before sending it again.";
  return { turn: "withdrawn/" + letter.updated_at, status: "withdrawn", phase: "final", reply };
}

/** Whether the recipient already has the result of the session's last turn, and that turn began after `since`. */
async function heardLast(db: SqlRunner, session: string, recipient: string, since: string) {
  const { rows } = await db.query(
    `with latest as (select id,abp_projection(turn)->>'started_at' as started from abp_turns where session=$1 order by epoch desc,pos desc,seq_id desc limit 1)
 select 1 from latest join turn_reports r on r.session_id=$1 and r.turn_id=latest.id and r.recipient=$2 and r.phase='final'
 where latest.started::timestamptz>$3::timestamptz`,
    [session, recipient, since],
  );
  return rows.length > 0;
}

async function turnResult(db: SqlRunner, session: string, epoch: number, turn: Turn) {
  let phase = "final";
  let status: string = turn.status;
  if (!turn.ended_at && !["completed", "failed", "interrupted"].includes(status)) {
    const summary = await sessionSummary(db, session);
    if (summary?.state.presence === "exited") status = "interrupted";
    else {
      const waiting = await waitingPhase(db, session, turn.id, summary);
      if (!waiting) return;
      phase = waiting;
      status = "waiting";
    }
  }
  const reply = (await letterReplies(db, session, epoch, turn.id, true)).at(-1) ?? "";
  return { turn: turn.id, status, reply, phase, epoch };
}

async function message(db: SqlRunner, session: string, result: { turn: string; status: string; reply: string }) {
  const row = first((await db.query("select count(*) as n from delegations where sender=$1 and sender_turn=$2 and not finished", [session, result.turn])).rows);
  const n = row ? int(row, "n") : 0;
  const background = (await sessionSummary(db, session))?.state.background;
  const count = background?.count ?? background?.tasks?.filter((task) => !task.parent).length ?? 0;
  const reply = Array.from(result.reply);
  return [
    `Cove report from ${session} — ${result.status}.`,
    n ? `${n} delegated task(s) still unfinished.` : "",
    count ? `${count} background task(s) still running.` : "",
    reply.slice(0, REPORT_REPLY_CHARS).join(""),
    reply.length > REPORT_REPLY_CHARS ? `… Read the full reply with cove read ${session}.` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

const done = { kind: "done" } as const;
function again(deps: SessionDeps): JobOutcome {
  return { kind: "again", at: new Date(deps.clock.now().getTime() + REPORT_POLL_MS) };
}

interface Mail {
  session: string;
  id: string;
  target: string;
  body: string;
}

type Result = Exclude<Awaited<ReturnType<typeof resolved>>, undefined | "cancelled">;
async function reserve(deps: SessionDeps, session: string, input: string, result: Result, route: ReturnType<typeof RouteSchema.parse>) {
  if (!route.length) return;
  const paths = "epoch" in result && result.epoch !== undefined ? await turnRoutes(deps.db, session, result.turn, result.epoch) : route;
  const body = await message(deps.db, session, result);
  for (const recipient of new Set(route.map((path) => path[0]))) {
    if (!recipient || ("since" in result && result.since && (await heardLast(deps.db, session, recipient, result.since)))) continue;
    const target = await destination(deps.db, recipient);
    if (!target) continue;
    const tail = paths.filter((path) => path[0] === recipient && path.length > 1).map((path) => path.slice(1));
    await enqueue(deps, { session, result, recipient, target, body, input, tail });
  }
}

interface Letter {
  session: string;
  result: Result;
  recipient: string;
  target: string;
  body: string;
  input: string;
  tail: string[][];
}
async function enqueue(deps: SessionDeps, { session, result, recipient, target, body, input, tail }: Letter) {
  const id = REPORT_PREFIX + deps.newId();
  await deps.db.transaction(async (tx) => {
    const created = first(
      (
        await tx.query(
          `insert into turn_reports(session_id,turn_id,recipient,phase,owner_id,input_id,target,body)
   values($1,$2,$3,$4,$5,$6,$7,$8) on conflict do nothing returning input_id`,
          [session, result.turn, recipient, result.phase, input, id, target, body],
        )
      ).rows,
    );
    if (created && tail[0]?.[0]) await recordDelegation(tx, deps, target, { input: id, sender: tail[0][0], turn: null, route: tail, wait: false });
  });
}

async function deliver(deps: SessionDeps, mail: Mail) {
  const release = admitWrite(deps.db, mail.target);
  if (!release) return again(deps);
  try {
    return await sendMail(deps, mail);
  } finally {
    release();
  }
}

async function sendMail(deps: SessionDeps, mail: Mail) {
  const { db } = deps;
  const { session, id, target, body } = mail;
  if (!(await letterDelivery(db, target, id))) {
    const stateNow = first(
      (
        await db.query(
          `select r.sent, exists(
           select 1 from delegations d where d.session_id=r.session_id and d.wait_until>$2
           and exists(select 1 from jsonb_array_elements(d.route) path where path->>0=r.recipient)
           and (d.input_id=r.owner_id or d.turn_id=r.turn_id or (d.turn_id is null and exists(
             select 1 from abp_items i where i.session=d.session_id and i.turn=r.turn_id
             and abp_projection(i.item)#>>'{body,input_id}'=d.input_id)))
         ) as held from turn_reports r where r.input_id=$1`,
          [id, deps.clock.now().toISOString()],
        )
      ).rows,
    );
    if (!stateNow || stateNow.sent) return done;
    if (stateNow.held) return again(deps);
    const current = await destination(db, target);
    if (current !== target) return redirect(deps, mail, current);
    const state = await sessionSummary(db, target);
    if (state?.archived_at || state?.state.presence === "exited") return redirect(deps, mail, undefined);
    if (busy(state)) return again(deps);
    const parts = letterParts([{ type: "text", text: body }], session);
    const ext = stampExt(undefined, ["from"], { from: { kind: "agent", session } });
    const answer = await deps.abp.call("session/prompt", jsonObject({ session: target, input_id: id, parts, ext, when_busy: "queue" }));
    if (answer.kind !== "ok") return again(deps);
  }
  await db.query("update turn_reports set sent=true where input_id=$1", [id]);
  return done;
}

async function redirect(deps: SessionDeps, { id, target }: Mail, current: string | undefined) {
  await deps.db.transaction(async (tx) => {
    const moved = await tx.query("update turn_reports set target=$2,sent=($2::text is null) where input_id=$1 and not sent", [id, current ?? null]);
    if (!moved.count) return;
    const old = first((await tx.query("delete from delegations where session_id=$1 and input_id=$2 returning route", [target, id])).rows);
    if (old && current) {
      const route = RouteSchema.parse(json(old, "route"));
      if (route[0]?.[0]) await recordDelegation(tx, deps, current, { input: id, sender: route[0][0], turn: null, route, wait: false });
    }
  });
  return current ? again(deps) : done;
}

function busy(summary: Awaited<ReturnType<typeof sessionSummary>>) {
  return summary?.state.activity === "working" || summary?.state.activity === "waiting" || summary?.pending_interactions;
}

async function processReport(deps: SessionDeps, session: string, input: string): Promise<JobOutcome> {
  const { db } = deps;
  const key = [session, input];
  const row = first((await db.query("select route,finished,wake_epoch,turn_id from delegations where session_id=$1 and input_id=$2", key)).rows);
  if (!row) return done;
  let finished = row.finished === true;
  if (!finished) {
    const result = await resolved(deps, session, input, row.wake_epoch == null ? undefined : { epoch: int(row, "wake_epoch"), turn: text(row, "turn_id") });
    if (result) {
      finished = result === "cancelled" || result.phase === "final";
      if (result !== "cancelled") await reserve(deps, session, input, result, RouteSchema.parse(json(row, "route")));
      await db.query("update delegations set finished=$3,turn_id=$4 where session_id=$1 and input_id=$2", [...key, finished, result === "cancelled" ? null : result.turn]);
    }
  }
  const pending = await db.query(`select input_id,target,body from turn_reports where session_id=$1 and owner_id=$2 and not sent order by seq_id`, key);
  const blocked = new Set<string>();
  for (const mail of pending.rows) {
    const target = text(mail, "target");
    if (blocked.has(target)) continue;
    const sent = await deliver(deps, { session, id: text(mail, "input_id"), target, body: text(mail, "body") });
    if (sent.kind === "again") blocked.add(target);
  }
  return finished && !blocked.size ? done : again(deps);
}

export function reportJobHandlers(deps: SessionDeps) {
  return {
    turn_report: async (job: JobRow): Promise<JobOutcome> => {
      const { session, input } = job.params;
      if (typeof session !== "string" || typeof input !== "string") throw new Error("invalid turn report job");
      return processReport(deps, session, input);
    },
  };
}
