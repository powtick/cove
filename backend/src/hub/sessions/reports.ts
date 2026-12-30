// One durable job follows each delegated input. The outbox freezes the text
// and ABP input id before sending. A replacement main can take pending mail.

import { letterParts } from "../../ops/letter.js";
import type { SqlRunner } from "../../platform/db.js";
import { REPORT_POLL_MS, REPORT_REPLY_CHARS } from "../../shared/constants.js";
import type { JobRow } from "../db/repos/jobs.js";
import { letterDelivery, letterReplies } from "../db/repos/letter.js";
import { first, int, json, text, textOrNull } from "../db/repos/row.js";
import { sessionFacts } from "../db/repos/sessions.js";
import { jsonObject } from "../handlers/context.js";
import type { JobOutcome } from "../jobs/runner.js";
import { stampExt } from "../stamp.js";
import { admitWrite } from "../topics/moving.js";
import { RouteSchema, recordDelegation } from "./delegations.js";
import type { SessionDeps } from "./deps.js";
import { sessionSummary } from "./model.js";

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

async function resolved(db: SqlRunner, session: string, input: string) {
  const delivery = await letterDelivery(db, session, input);
  const turn = delivery?.turn;
  if (!turn || !delivery) {
    if (delivery?.input.state === "cancelled") return "cancelled";
    if (!delivery && input.startsWith("report/")) return;
    if (delivery?.input.state === "failed" || (await sessionFacts(db, session))?.archived) return { turn: "input/" + input, status: "failed", reply: "" };
    return;
  }
  let status: string = turn.status;
  if (!turn.ended_at && !["completed", "failed", "interrupted"].includes(status)) {
    const summary = await sessionSummary(db, session);
    if (summary?.state.presence === "exited") status = "interrupted";
    else if (summary?.state.activity === "waiting" || summary?.pending_interactions) status = "waiting";
    else return;
  }
  const reply = (await letterReplies(db, session, delivery.epoch, turn.id, true)).at(-1) ?? "";
  return { turn: turn.id, status, reply };
}

async function message(db: SqlRunner, session: string, result: { turn: string; status: string; reply: string }) {
  const row = first((await db.query("select count(*) as n from delegations where sender=$1 and sender_turn=$2 and not finished", [session, result.turn])).rows);
  const n = row ? int(row, "n") : 0;
  const reply = Array.from(result.reply);
  return [
    `Cove report from ${session} — ${result.status}.`,
    n ? `${n} delegated task(s) still unfinished.` : "",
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
  input: string;
  turn: string;
  id: string;
  target: string;
  body: string;
}

async function reserve(deps: SessionDeps, mail: Mail, tail: ReturnType<typeof RouteSchema.parse>) {
  const { session, input, turn, id, target, body } = mail;
  return deps.db.transaction(async (tx) => {
    const row = first((await tx.query("select received,wait_until>$3 as held from delegations where session_id=$1 and input_id=$2 for update", [session, input, deps.clock.now().toISOString()])).rows);
    if (!row || row.received) return done;
    if (row.held) return again(deps);
    const created = first(
      (
        await tx.query(
          `insert into turn_reports(session_id,turn_id,input_id,target,body)
    values($1,$2,$3,$4,$5) on conflict do nothing returning input_id`,
          [session, turn, id, target, body],
        )
      ).rows,
    );
    if (!created) return done;
    // Only the remaining, strictly shorter route is inherited by the continuation.
    if (tail[0]) await recordDelegation(tx, deps, target, { input: id, sender: tail[0].session, turn: null, route: tail, wait: false });
  });
}

// Keep the same delivery id across retries. A continuation follows only an accepted letter.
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
  const { session, turn, id, target, body } = mail;
  if (!(await letterDelivery(db, target, id))) {
    const held = first((await db.query("select received,wait_until>$3 as held from delegations where session_id=$1 and input_id=$2", [session, mail.input, deps.clock.now().toISOString()])).rows);
    if (held?.received) return redirect(deps, mail, undefined);
    if (held?.held) return again(deps);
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
  await db.query("update turn_reports set sent=true where session_id=$1 and turn_id=$2", [session, turn]);
  return done;
}

async function redirect(deps: SessionDeps, { session, turn, id, target }: Mail, current: string | undefined) {
  await deps.db.transaction(async (tx) => {
    const old = first((await tx.query("delete from delegations where session_id=$1 and input_id=$2 returning route", [target, id])).rows);
    await tx.query("update turn_reports set target=$3 where session_id=$1 and turn_id=$2", [session, turn, current ?? null]);
    if (old && current) {
      const route = RouteSchema.parse(json(old, "route"));
      if (route[0]) await recordDelegation(tx, deps, current, { input: id, sender: route[0].session, turn: null, route, wait: false });
    }
  });
  return current ? again(deps) : done;
}

function busy(summary: Awaited<ReturnType<typeof sessionSummary>>) {
  return summary?.state.activity === "working" || summary?.state.activity === "waiting" || summary?.pending_interactions;
}

async function processReport(deps: SessionDeps, session: string, input: string, id: string): Promise<JobOutcome> {
  const { db } = deps;
  const key = [session, input];
  const row = first((await db.query("select route,turn_id,finished,received from delegations where session_id=$1 and input_id=$2", key)).rows);
  if (!row) return done;
  const [recipient, ...tail] = RouteSchema.parse(json(row, "route"));
  const turn = textOrNull(row, "turn_id");
  if (row.finished && (!turn || !recipient)) return done;
  const sent = turn && first((await db.query("select input_id,target,body,sent from turn_reports where session_id=$1 and turn_id=$2", [session, turn])).rows);
  if (sent) {
    if (sent.sent || !sent.target || sent.input_id !== id) return done;
    return deliver(deps, { session, input, turn, id, target: text(sent, "target"), body: text(sent, "body") });
  }
  const result = await resolved(db, session, input);
  if (!result) return again(deps);
  if (!row.finished) await db.query("update delegations set finished=true,turn_id=$3 where session_id=$1 and input_id=$2", [...key, result === "cancelled" ? null : result.turn]);
  if (result === "cancelled" || !recipient || row.received) return done;
  const target = await destination(db, recipient.session);
  if (!target) return done;
  const mail = { session, input, turn: result.turn, id, target, body: await message(db, session, result) };
  return (await reserve(deps, mail, tail)) ?? deliver(deps, mail);
}

export function reportJobHandlers(deps: SessionDeps) {
  return {
    turn_report: async (job: JobRow): Promise<JobOutcome> => {
      const { session, input } = job.params;
      if (typeof session !== "string" || typeof input !== "string") throw new Error("invalid turn report job");
      return processReport(deps, session, input, "report/" + job.id);
    },
  };
}
