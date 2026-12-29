// The automations page's actions in the App (tasks/actions.ts): one request each, what it met said where it was asked.
import type { JsonValue } from "@agent-bridge/protocol";
import { runDetached } from "../../../shared/detached";
import type { TaskActions } from "../tasks/actions";
import { openTask } from "../tasks/store";
import { recordWriteFailure, type WriteFailure } from "./actions";
import { uploadAttachmentsOnHub } from "./attachments-web";
import { idIn } from "./create-web";
import type { HubDataRuntime } from "./hub";
import { useOpsState } from "./ops-state";
import { cancelRunOp, deleteTaskOp, duplicateTaskOp, holdDomainOp, pauseTaskOp, runTaskOp, saveTaskOp, seeTaskOp } from "./task-ops";
import { scoped, unscoped } from "./view";

/** Where a refused “Pause All” is said. */
export const holdKey = (domain: string) => `tasks:${domain}`;

export function hubActions(runtime: HubDataRuntime): TaskActions {
  /** Sends one write; a refusal, or an answer that never came, stays at `key`. */
  const send = async (at: { key: string; hubId: string; op: string; requestId?: string; onDone?: WriteFailure["onDone"] }, write: () => Promise<void>): Promise<void> => {
    const { clearError, clearUnknown } = useOpsState.getState();
    clearError(at.key);
    clearUnknown(at.key);
    try {
      await write();
    } catch (error) {
      recordWriteFailure(at.key, { hubId: at.hubId, op: `_cove/${at.op}`, error, ...(at.requestId !== undefined && { requestId: at.requestId }), ...(at.onDone && { onDone: at.onDone }) });
    }
  };
  /** The same for one task. Only a write that carries a request id can be looked up by it later. */
  const act = (id: string, op: string, write: () => Promise<void>, requestId?: string) =>
    runDetached(op, send({ key: id, hubId: unscoped(id)?.hub ?? "", op, ...(requestId !== undefined && { requestId }) }, write));
  const make = (id: string, op: string, write: (requestId: string) => Promise<void>) => {
    const requestId = crypto.randomUUID();
    act(id, op, () => write(requestId), requestId);
  };
  return {
    run: (id) => make(id, "task/run", (requestId) => runTaskOp(runtime, id, requestId)),
    pause: (id, paused) => act(id, paused ? "task/pause" : "task/resume", () => pauseTaskOp(runtime, id, paused)),
    hold: (domain, paused) =>
      runDetached(
        "task.hold",
        send({ key: holdKey(domain), hubId: domain, op: "domain/update_settings" }, () => holdDomainOp(runtime, domain, paused)),
      ),
    cancel: (task, run) => act(task, "task/cancel_run", () => cancelRunOp(runtime, run)),
    duplicate: (id) => make(id, "task/duplicate", async (requestId) => openTask(await duplicateTaskOp(runtime, id, requestId))),
    remove: (id) => act(id, "task/delete", () => deleteTaskOp(runtime, id)),
    // Only a mark: when it cannot be told now, the next look tells it.
    see: (id) =>
      runDetached(
        "task.mark_seen",
        seeTaskOp(runtime, id).catch(() => undefined),
      ),
    save: ({ domain, files, at, ...set }, done) => {
      const requestId = crypto.randomUUID();
      const write = async () => {
        const parts = await uploadAttachmentsOnHub(domain, files);
        const refs = parts.flatMap((part) => (part.type === "image" || part.type === "attachment" ? [{ name: part.name ?? "", ref: part.ref, as: part.type }] : []));
        done(await saveTaskOp(runtime, domain, set, refs, requestId));
      };
      if (set.was) return send({ key: at, hubId: domain, op: "task/update" }, write);
      const onDone = (result: JsonValue | undefined) => {
        const id = idIn(result, "task");
        if (id) done(scoped(domain, id));
      };
      return send({ key: at, hubId: domain, op: "task/create", requestId, onDone }, write);
    },
  };
}
