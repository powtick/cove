// Renderer-only wrapper around `create-ops.ts` bound to the Electron `live` runtime.

import type { JsonValue } from "@agent-bridge/protocol";
import { recordWriteFailure } from "./actions";
import { type CreateSessionInput, type CreateSessionOutcome, createSessionOp } from "./create-ops";
import { CoveError } from "./link";
import { live } from "./live";
import { useOpsState } from "./ops-state";
import { scoped } from "./view";

function sessionIdFromResult(result: JsonValue | undefined): string | undefined {
  if (typeof result !== "object" || result === null || Array.isArray(result)) return undefined;
  const session: unknown = Reflect.get(result, "session");
  if (typeof session !== "object" || session === null || Array.isArray(session)) return undefined;
  const id: unknown = Reflect.get(session, "id");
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
    useOpsState.getState().expectOpen(outcome.scopedId, outcome.face);
    return outcome;
  }
  if (outcome.kind === "failed") {
    const face = input.form === "terminal" ? "terminal" : "chat";
    recordWriteFailure("new", {
      hubId: input.hubId,
      op: "_cove/session/create",
      error: outcome.error,
      requestId: outcome.requestId,
      onDone: (res) => {
        const id = sessionIdFromResult(res);
        if (id) useOpsState.getState().expectOpen(scoped(input.hubId, id), face);
      },
    });
  }
  return outcome;
}
