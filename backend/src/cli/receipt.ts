// Add the reason visible in the recipient's live snapshot to a queued CLI receipt.
import { isJsonObject, type JsonValue } from "@agent-bridge/protocol";
import { sessionOfLetter } from "../ops/cli-session.js";
import { OPS, type OpResult } from "../ops/index.js";
import type { CliCaller } from "./wait.js";

export async function explainReceipt(call: CliCaller, receipt: JsonValue): Promise<JsonValue> {
  if (!isJsonObject(receipt) || receipt.state !== "queued" || typeof receipt.input_id !== "string") return receipt;
  const session = sessionOfLetter(receipt.input_id);
  if (!session) return receipt;
  const read = await call.call("session/get", { session });
  if (!read.ok) return receipt;
  const snapshot = OPS["session/get"].result.safeParse(read.result);
  if (!snapshot.success) return receipt;
  const view = snapshot.data;
  const input = view.inputs.find((i) => i.id === receipt.input_id);
  if (input && input.state !== "queued") return { ...receipt, state: input.state, ...(input.error && { error: input.error }) };
  return { ...receipt, queue_reason: input?.native ? "native" : queueReason(view, input?.position) };
}

function queueReason(view: OpResult<"session/get">, position?: number): string {
  if (view.status?.input_draft) return "input_draft";
  if (view.status?.typing) return "local_input";
  if (view.interactions.length) return "pending_interaction";
  if (view.session.state.activity === "working") return "busy";
  return position && position > 1 ? "earlier_input" : "waiting_for_terminal";
}
