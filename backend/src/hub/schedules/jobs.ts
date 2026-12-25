// The job kinds of scheduled tasks (docs/architecture/tables.md §3.1).
import type { Clock } from "../../shared/clock.js";
import { CLEANUP_BATCH, CLEANUP_INTERVAL_MS } from "../../shared/constants.js";
import type { JobRow } from "../db/repos/jobs.js";
import type { JobOutcome } from "../jobs/runner.js";
import type { Schedules } from "./service.js";

export function taskJobHandlers(schedules: Schedules, clock: Clock) {
  return {
    task_due: (job: JobRow) => schedules.due(job),
    cleanup_task_runs: async (): Promise<JobOutcome> => {
      const full = (await schedules.cleanup(CLEANUP_BATCH)) >= CLEANUP_BATCH;
      return { kind: "again", at: new Date(clock.now().getTime() + (full ? 0 : CLEANUP_INTERVAL_MS)) };
    },
  };
}
