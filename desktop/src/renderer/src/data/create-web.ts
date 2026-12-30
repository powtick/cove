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

/** App-mode wrapper: creates a session on the hub, opens it on success, or surfaces inline error / `result_unknown`. */
export async function createSessionOnHub(input: Omit<CreateSessionInput, "ids">, beforeOpen?: (created: Extract<CreateSessionOutcome, { ok: true }>) => void): Promise<CreateSessionOutcome> {
  if (!live) return { ok: false, kind: "failed", error: new CoveError("not_connected"), requestId: "" };
  useOpsState.getState().clearError("new");
  const outcome = await createSessionOp(live, input);
  if (outcome.ok) {
    useOpsState.getState().clearUnknown("new");
    beforeOpen?.(outcome);
    useOpsState.getState().expectOpen(outcome.scopedId, outcome.face, outcome.topic);
    return outcome;
  }
  if (outcome.kind === "failed") {
    if (handleTopicError(input, outcome.error)) return outcome;
    const face = input.form === "terminal" ? "terminal" : "chat";
    recordWriteFailure("new", {
      hubId: input.hubId,
      op: input.topic ? ("name" in input.topic ? "_cove/topic/start" : "_cove/topic/replace") : "_cove/session/create",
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

function handleTopicError(input: CreateSessionInput, error: unknown) {
  if (!input.topic || !(error instanceof CoveError)) return false;
  // Another device was faster: its main session stands. One that had started already stays in the topic. The topic says so.
  if ("id" in input.topic && error.name === "conflict") {
    useOpsState.getState().setError(TOPICS_OPS, error.data.session === undefined ? "topic_replaced" : "topic_replaced_kept");
    useStore.getState().openTopic(scoped(input.hubId, input.topic.id));
    return true;
  }
  const { name, data } = error;
  if (name === "topic_home_failed") {
    useOpsState.getState().setError("new", { key: "topics.homeFailed", reason: typeof data.reason === "string" ? data.reason : "" });
    return true;
  }
  if (name === "capability_missing" && !input.place) {
    const id = typeof data.device === "string" ? data.device : input.device;
    const device = live?.store.getState().domains[input.hubId]?.data.devices[id]?.name ?? id;
    useOpsState.getState().setError("new", { key: "topics.homeOld", device });
    return true;
  }
  return false;
}
