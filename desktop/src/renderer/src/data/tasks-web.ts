// The automations page's actions in the App (tasks/actions.ts): one request each, what it met said where it was asked.
import { runDetached } from "../../../shared/detached";
import { useStore } from "../store";
import type { TaskActions } from "../tasks/actions";
import { openTask, showTaskList } from "../tasks/store";
import { recordWriteFailure } from "./actions";
import { uploadAttachmentsOnHub } from "./attachments-web";
import type { HubDataRuntime } from "./hub";
import { useOpsState } from "./ops-state";
import { cancelRunOp, deleteTaskOp, duplicateTaskOp, holdDomainOp, pauseTaskOp, runTaskOp, saveTaskOp, seeTaskOp } from "./task-ops";
import { unscoped } from "./view";

/** Where a refused save is said. */
export const SAVE_KEY = "task";
/** Where a refused “Pause All” is said. */
export const holdKey = (domain: string) => `tasks:${domain}`;

export function hubActions(runtime: HubDataRuntime): TaskActions {
  /** Sends one write; a refusal, or an answer that never came, stays at `key`. */
  const send = async (at: { key: string; hubId: string; op: string; requestId?: string }, write: () => Promise<void>): Promise<boolean> => {
    const { clearError, clearUnknown } = useOpsState.getState();
    clearError(at.key);
    clearUnknown(at.key);
    try {
      await write();
      return true;
    } catch (error) {
      recordWriteFailure(at.key, { hubId: at.hubId, op: `_cove/${at.op}`, error, ...(at.requestId !== undefined && { requestId: at.requestId }) });
      return false;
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
    remove: (id) =>
      act(id, "task/delete", async () => {
        await deleteTaskOp(runtime, id);
        if (useStore.getState().task === id) showTaskList();
      }),
    // Only a mark: when it cannot be told now, the next look tells it.
    see: (id) =>
      runDetached(
        "task.mark_seen",
        seeTaskOp(runtime, id).catch(() => undefined),
      ),
    save: ({ domain, files, ...set }) => {
      const requestId = crypto.randomUUID();
      return send({ key: SAVE_KEY, hubId: domain, op: set.was ? "task/update" : "task/create", requestId }, async () => {
        const parts = await uploadAttachmentsOnHub(domain, files);
        const refs = parts.flatMap((part) => (part.type === "image" || part.type === "attachment" ? [{ name: part.name ?? "", ref: part.ref, as: part.type }] : []));
        await saveTaskOp(runtime, domain, set, refs, requestId);
      });
    },
  };
}
