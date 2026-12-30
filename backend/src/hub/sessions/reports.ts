// One durable job follows each delegated input. The outbox freezes the text and
// destination before the first send. Its ABP input id survives a lost reply.

import type { SqlRunner } from "../../platform/db.js";
import { REPORT_POLL_MS, REPORT_REPLY_CHARS } from "../../shared/constants.js";
import type { JobRow } from "../db/repos/jobs.js";
import { letterDelivery, letterReplies } from "../db/repos/letter.js";
import { first, int, json, text, textOrNull } from "../db/repos/row.js";
import { sessionFacts } from "../db/repos/sessions.js";
import { jsonObject } from "../handlers/context.js";
import type { JobOutcome } from "../jobs/runner.js";
import { RouteSchema, recordDelegation } from "./delegations.js";
import type { SessionDeps } from "./deps.js";
import { authoredInput } from "./letter.js";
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
    if (tail.length) await recordDelegation(tx, deps, target, { input: id, sender: session, turn, route: tail, wait: false });
  });
}

async function deliver(deps: SessionDeps, { session, turn, id, target, body }: Mail) {
  const { db } = deps;
  if (!(await letterDelivery(db, target, id))) {
    const facts = await sessionFacts(db, target);
    if (!facts || facts.archived) return done;
    const prompt = await authoredInput(db, { kind: "agent", session }, { input_id: id, parts: [{ type: "text", text: body }] });
    const answer = await deps.abp.call("session/prompt", jsonObject({ session: target, ...prompt, when_busy: "queue" }));
    if (answer.kind !== "ok") return again(deps);
  }
  await db.query("update turn_reports set sent=true where session_id=$1 and turn_id=$2", [session, turn]);
  return done;
}

function busy(summary: Awaited<ReturnType<typeof sessionSummary>>) {
  return summary?.state.activity === "working" || summary?.state.activity === "waiting" || summary?.pending_interactions;
}

async function processReport(deps: SessionDeps, session: string, input: string, id: string): Promise<JobOutcome> {
  const { db } = deps;
  const key = [session, input];
  const row = first((await db.query("select * from delegations where session_id=$1 and input_id=$2", key)).rows);
  if (!row) return done;
  const [recipient, ...tail] = RouteSchema.parse(json(row, "route"));
  const turn = textOrNull(row, "turn_id");
  if (row.finished && (row.received || !turn || !recipient)) return done;
  const sent = turn && first((await db.query("select * from turn_reports where session_id=$1 and turn_id=$2", [session, turn])).rows);
  if (sent) {
    if (sent.sent || sent.input_id !== id) return done;
    return deliver(deps, { session, input, turn, id, target: text(sent, "target"), body: text(sent, "body") });
  }
  const result = await resolved(db, session, input);
  if (!result) return again(deps);
  if (!row.finished) await db.query("update delegations set finished=true,turn_id=$3 where session_id=$1 and input_id=$2", [...key, result === "cancelled" ? null : result.turn]);
  if (result === "cancelled" || !recipient || row.received) return done;
  const target = await destination(db, recipient.session);
  if (!target) return done;
  const summary = await sessionSummary(db, target);
  if (busy(summary)) return again(deps);
  if (summary?.state.presence === "exited" || summary?.archived_at) return done;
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
