import type { JobRow } from "../../db/repos/jobs.js";
import type { PushCoordinator } from "./coordinator.js";

export function pushJobHandlers(push: PushCoordinator) {
  return {
    push_send: (job: JobRow) => push.deliver(job),
    push_withdraw: (job: JobRow) => push.deliver(job),
    push_escalate: (job: JobRow) => push.escalate(job),
    cleanup_notifications: () => push.cleanup(),
  };
}
