// Renderer-only wrapper around `create-ops.ts` bound to the Electron `live` runtime.

import type { JsonValue } from "@agent-bridge/protocol";
import { useStore } from "../store";
import { recordWriteFailure } from "./actions";
import { type CreateSessionInput, type CreateSessionOutcome, createSessionOp } from "./create-ops";
import { CoveError } from "./link";
import { live } from "./live";
import { TOPICS_OPS, useOpsState } from "./ops-state";
import { scoped } from "./view";

/** The id of what a stored result has under `key`. */
export function idIn(result: JsonValue | undefined, key: "session" | "topic" | "task"): string | undefined {
  if (typeof result !== "object" || result === null || Array.isArray(result)) return undefined;
  const made: unknown = Reflect.get(result, key);
  if (typeof made !== "object" || made === null || Array.isArray(made)) return undefined;
  const id: unknown = Reflect.get(made, "id");
  return typeof id === "string" && id.length > 0 ? id : undefined;
}

/** App-mode wrapper: creates a session on the hub, opens it on success, or surfaces inline error / `result_unknown` under `key`. */
export async function createSessionOnHub(
  input: Omit<CreateSessionInput, "ids">,
  beforeOpen?: (created: Extract<CreateSessionOutcome, { ok: true }>) => void,
  key = "new",
): Promise<CreateSessionOutcome> {
  if (!live) return { ok: false, kind: "failed", error: new CoveError("not_connected"), requestId: "" };
  useOpsState.getState().clearError(key);
  const outcome = await createSessionOp(live, input);
  if (outcome.ok) {
    useOpsState.getState().clearUnknown(key);
    beforeOpen?.(outcome);
    useOpsState.getState().expectOpen(outcome.scopedId, outcome.face, outcome.topic);
    return outcome;
  }
  if (outcome.kind === "failed") {
    // Another device was faster: its main session stands. One that had started already stays in the topic. The topic says so.
    if (input.topic && "id" in input.topic && outcome.error instanceof CoveError && outcome.error.name === "conflict") {
      useOpsState.getState().setError(TOPICS_OPS, outcome.error.data.session === undefined ? "topic_replaced" : "topic_replaced_kept");
      useStore.getState().openTopic(scoped(input.hubId, input.topic.id));
      return outcome;
    }
    const face = input.form === "terminal" ? "terminal" : "chat";
    recordWriteFailure(key, {
      hubId: input.hubId,
      op: "_cove/session/create",
      error: outcome.error,
      requestId: outcome.requestId,
      onDone: (res) => {
        const id = idIn(res, "session");
        const topic = idIn(res, "topic");
        if (id) useOpsState.getState().expectOpen(scoped(input.hubId, id), face, topic && scoped(input.hubId, topic));
      },
    });
  }
  return outcome;
}
