// Follow the stored input even after its final update leaves the live snapshot.
import type { PendingInput, Turn } from "@agent-bridge/protocol";
import type { SqlRunner } from "../../../platform/db.js";
import { int, text } from "./row.js";

export async function letterDelivery(db: SqlRunner, session: string, id: string) {
  const { rows } = await db.query(
    `with latest as (
 select epoch,abp_projection(envelope)#>'{event,input}' as input from abp_events
 where session=$1 and case when strpos(envelope,$3)>0
 then abp_projection(envelope)#>>'{event,input,id}'=$2 else false end
 order by epoch desc,seq desc limit 1)
 select latest.epoch,latest.input::text as input,t.turn from latest
 left join abp_items i on i.session=$1 and i.epoch=latest.epoch and i.id=latest.input->>'item'
 left join abp_turns t on t.session=i.session and t.epoch=i.epoch and t.id=i.turn`,
    [session, id, JSON.stringify(id)],
  );
  const row = rows[0];
  if (!row) return undefined;
  const input: PendingInput = JSON.parse(text(row, "input"));
  const turn: Turn | undefined = row.turn == null ? undefined : JSON.parse(text(row, "turn"));
  return { input, turn, epoch: int(row, "epoch") };
}

export async function letterReplies(db: SqlRunner, session: string, epoch: number, turn: string, preferFinal = false) {
  const { rows } = await db.query(
    `select abp_projection(item)#>>'{body,text}' as reply from abp_items
 where session=$1 and epoch=$2 and turn=$3 and abp_projection(item)#>>'{body,type}'='agent_message'
 and abp_projection(item)->>'parent' is null and abp_projection(item)#>>'{actor,kind}' is distinct from 'subagent'
 and abp_projection(item)#>>'{body,delivery}' is distinct from 'async' and abp_projection(item)->>'hidden' is distinct from 'true'
 order by case when $4 and abp_projection(item)#>>'{body,phase}'='final' then 1 else 0 end,pos,seq_id`,
    [session, epoch, turn, preferFinal],
  );
  return rows.map((row) => text(row, "reply"));
}
