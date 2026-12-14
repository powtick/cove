// Promises nobody awaits (clipboard writes, font loading, host calls) go through here, so a failure
// is reported instead of dropped the way `void promise` drops it. Each entry point says where a
// failure goes: the main process writes a log line, the renderer keeps the last few so the dev
// hooks and tests can read them. Pure, so it works in both the main process and the renderer.

/** Where a detached task's failure goes; entry points and tests pass their own. */
export type DetachedErrorSink = (task: string, error: unknown) => void;

/** How many failures the default sink keeps. */
const KEPT = 20;

const failures: { task: string; error: string }[] = [];

function keep(task: string, error: unknown): void {
  failures.push({ task, error: error instanceof Error ? `${error.name}: ${error.message}` : String(error) });
  if (failures.length > KEPT) failures.shift();
}

let sink: DetachedErrorSink = keep;

/** Sends later failures somewhere else (the main process logs them). */
export function setDetachedErrorSink(next: DetachedErrorSink): void {
  sink = next;
}

/** The failures the default sink kept, oldest first. */
export function detachedFailures(): { task: string; error: string }[] {
  return [...failures];
}

/**
 * Starts `promise` without awaiting it and reports its failure under the name `task`. Takes the
 * missing promise too (`navigator.clipboard?.writeText(…)` where there is no clipboard).
 */
export function runDetached(task: string, promise: Promise<unknown> | undefined, onError?: DetachedErrorSink): void {
  promise?.catch((error: unknown) => (onError ?? sink)(task, error));
}

/** A failure caught in an event handler, which nothing awaits either: reported the same way, under `task`. */
export function reportDetached(task: string, error: unknown): void {
  sink(task, error);
}
