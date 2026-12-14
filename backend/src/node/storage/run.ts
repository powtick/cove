// A run is clean only after the runtime has finished stopping. A missing stop gives no time or cause of death.
import { TimestampSchema } from "@agent-bridge/protocol";
import * as z from "zod";
import type { Clock } from "../../platform/clock.js";
import { NODE_LOCAL_FORMAT_VERSION } from "../../shared/constants.js";
import { readJsonFile, writeJsonAtomic } from "../../shared/json-file.js";
import type { Logger } from "../../shared/log.js";

const Run = z.object({
  format: z.literal(NODE_LOCAL_FORMAT_VERSION),
  pid: z.int().positive(),
  started_at: TimestampSchema,
  stopped_at: TimestampSchema.optional(),
});

/** A diagnostic file must never prevent startup or shutdown. */
export async function recordNodeRun(path: string, pid: number, clock: Clock, log: Logger) {
  const now = () => new Date(clock.now()).toISOString();
  const run = { format: NODE_LOCAL_FORMAT_VERSION, pid, started_at: now() };
  const previous = await readJsonFile(path, Run);
  if (previous.ok && !previous.value.stopped_at) {
    log.warn("node_previous_unclean_exit", { previous_pid: previous.value.pid, previous_started_at: previous.value.started_at });
  } else if (!previous.ok && previous.kind !== "missing") {
    log.warn("node_run_record_failed", { operation: "read" });
  }
  try {
    await writeJsonAtomic(path, run);
  } catch {
    log.warn("node_run_record_failed", { operation: "start" });
    return;
  }

  return async () => {
    // A replacement may already have started while this instance was draining.
    const current = await readJsonFile(path, Run);
    if (!current.ok) return log.warn("node_run_record_failed", { operation: "read" });
    if (current.value.pid !== pid || current.value.started_at !== run.started_at) return;
    await writeJsonAtomic(path, { ...run, stopped_at: now() }).catch(() => log.warn("node_run_record_failed", { operation: "stop" }));
  };
}
