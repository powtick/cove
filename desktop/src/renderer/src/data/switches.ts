// The switch is a fact separate from delivery. Its id joins history, input receipts and message stamps.
import { type Ext, isJsonObject, knownItemBody, type SessionSnapshot } from "@agent-bridge/protocol";
import { COVE_EXT, type ServiceSwitchReceipt, ServiceSwitchReceiptSchema } from "@cove/backend/ops";
import type { SwitchFailure, Turn } from "../conversation";
import { call, PAGE_LIMIT, type Requester } from "./cove";
import { modelLabels } from "./model-menu";
import type { SessionConfigItem } from "./timeline";

export function switchStamp(ext: Ext | undefined, input: string) {
  const cove = ext?.[COVE_EXT];
  if (!isJsonObject(cove) || !cove.service_switch) return;
  const record = ServiceSwitchReceiptSchema.safeParse(cove.service_switch).data;
  return record?.input_id === input ? record : undefined;
}

export async function readSwitches(link: Requester, session: string, current: () => boolean) {
  const records: ServiceSwitchReceipt[] = [];
  let after: string | undefined;
  do {
    const page = await call(link, "session/switch_history", { session, limit: PAGE_LIMIT, after });
    if (!current()) return;
    records.push(...page.items);
    after = page.next;
  } while (after);
  return records;
}

function mergeSwitches(snapshot: SessionSnapshot, history: readonly ServiceSwitchReceipt[], inputs: readonly ServiceSwitchReceipt[]) {
  const records = new Map<string, ServiceSwitchReceipt>();
  for (const record of inputs) records.set(record.id, record);
  for (const item of snapshot.items) {
    if (!item.ext) continue;
    const body = knownItemBody(item.body);
    if (body?.type !== "user_message" || !body.input_id) continue;
    const record = switchStamp(item.ext, body.input_id);
    if (record) records.set(record.id, record);
  }
  for (const record of history) records.set(record.id, record);
  return records;
}

/** Attach changes to actual messages only. A refusal gets a chronological slot without adding a fake turn. */
export function switchLines(
  snapshot: SessionSnapshot,
  turns: Turn[],
  config: readonly SessionConfigItem[],
  history: readonly ServiceSwitchReceipt[] = [],
  inputs: readonly ServiceSwitchReceipt[] = [],
) {
  const records = mergeSwitches(snapshot, history, inputs);
  const failures: SwitchFailure[] = [];
  if (!records.size) return failures;
  const label = modelLabels(config);
  const display = (pick: ServiceSwitchReceipt["target"]) => [label(pick.service, pick.model ?? ""), pick.effort].filter(Boolean).join(" ");
  const byInput = new Map(turns.map((turn) => [turn.key, turn]));
  const first = turns[0]?.from.at;
  let before = 0;
  for (const record of [...records.values()].sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.id.localeCompare(b.id))) {
    const model = display(record.target);
    const { at, input_id: input } = record;
    if (record.outcome === "switched") {
      const turn = byInput.get(`input:${input}`);
      if (turn && !turn.sending && !turn.unsent) turn.switched = { model, at };
      continue;
    }
    if (snapshot.has_more_before && first && Date.parse(at) < Date.parse(first)) continue;
    while (before < turns.length && Date.parse(turns[before]?.from.at ?? "") <= Date.parse(at)) before++;
    failures.push({ id: record.id, input, before, model, reason: record.reason ?? "service_switch_failed", ...(record.restored && { previous: display(record.restored) }) });
  }
  return failures;
}
