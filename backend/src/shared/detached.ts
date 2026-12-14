// Promises nobody awaits (socket callbacks, timer ticks, signal handlers) go through here,
// so a failure is reported instead of dropped; `void promise` would drop it silently.

/** Where a detached task's failure goes; tests pass their own. */
export type DetachedErrorSink = (task: string, error: unknown) => void;

/** Starts `promise` without awaiting it and reports its failure under the name `task`. */
export function runDetached(task: string, promise: Promise<unknown>, onError: DetachedErrorSink = reportToStderr): void {
  promise.catch((error: unknown) => onError(task, error));
}

function reportToStderr(task: string, error: unknown): void {
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  process.stderr.write(`${JSON.stringify({ level: "error", event: "detached_task_failed", task, error: message })}\n`);
}
