// The main process's output: one JSON line per event on stderr, as the backend's log does. The
// window shows nothing of this; it is for a crash report or a terminal run of the app.

/** Where the main process's detached tasks report a failure (shared/detached.ts). */
export function logFailure(task: string, error: unknown): void {
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  process.stderr.write(`${JSON.stringify({ level: "error", event: "detached_task_failed", task, error: message })}\n`);
}
