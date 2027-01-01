import type { InputReceipt } from "@agent-bridge/protocol";
import { INPUT_RETRY_FIRST_MS, INPUT_RETRY_MAX_MS, INPUT_RETRY_WINDOW_MS } from "@cove/backend/ops";
import { clock } from "./clock";
import { CoveError } from "./link";

export type RetryClock = Pick<typeof clock, "now" | "after">;

export const uncertainDelivery = new Set(["timed_out", "connection_lost", "bad_response", "result_unknown", "delivery_unknown", "delivery_unconfirmed", "delivery_timeout"]);

function canRetry(error: unknown): boolean {
  if (!(error instanceof CoveError) || !error.retryable || uncertainDelivery.has(error.name)) return false;
  if (["not_connected", "idempotency_mismatch", "service_switch_failed"].includes(error.name)) return false;
  return !(error.name === "conflict" && error.data.reason === "topic_moving");
}

/** The caller keeps the same input and upload references in flight until the first receipt. */
export async function sendInput(send: () => Promise<InputReceipt>, pending: () => boolean, time: RetryClock = clock): Promise<InputReceipt> {
  const deadline = time.now() + INPUT_RETRY_WINDOW_MS;
  let delay = INPUT_RETRY_FIRST_MS;
  for (;;) {
    try {
      return await send();
    } catch (error) {
      const remaining = deadline - time.now();
      if (!canRetry(error) || remaining <= 0 || !pending()) throw error;
      await new Promise<void>((resolve) => time.after(Math.min(delay, remaining), resolve));
      if (!pending() || time.now() >= deadline) throw error;
      delay = Math.min(2 * delay, INPUT_RETRY_MAX_MS);
    }
  }
}
