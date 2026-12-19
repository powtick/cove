// A hand-started agent shares a terminal with its shell. Confirm its identity again before escalating.
import type { Scheduler } from "../../platform/clock.js";
import { TERMINAL_FOREGROUND_GRACE_MS, TERMINAL_FOREGROUND_INTERVAL_MS } from "../../shared/constants.js";
import { runDetached } from "../../shared/detached.js";
import { TERMINAL_HOST_ACCESS_DENIED, TERMINAL_HOST_UNAVAILABLE, type TerminalHost, TerminalHostError } from "../terminal-hosts/host.js";
import type { TerminalSessionRecord } from "./records.js";
import { sameProgram } from "./session-types.js";

function waitForExitOrDeadline(scheduler: Scheduler, delay: number, exit: AbortSignal): Promise<void> {
  if (exit.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = scheduler.scheduleOnce(done, delay);
    function done() {
      timer.cancel();
      exit.removeEventListener("abort", done);
      resolve();
    }
    exit.addEventListener("abort", done, { once: true });
  });
}

/** An absent terminal proves exit. A failed call on a disconnected transport proves nothing. */
async function foregroundPresent(host: TerminalHost, record: TerminalSessionRecord): Promise<boolean | undefined> {
  try {
    const current = await host.inspect?.(record.terminal);
    return current !== undefined && sameProgram(record, current);
  } catch (error) {
    if (host.online || (error instanceof TerminalHostError && error.code !== TERMINAL_HOST_UNAVAILABLE && error.code !== TERMINAL_HOST_ACCESS_DENIED)) throw error;
    return undefined;
  }
}

/** Also works for a saved record that could not be attached when the node started. */
export async function endForeground(host: TerminalHost, scheduler: Scheduler, record: TerminalSessionRecord, pid: number, exited?: Promise<void>): Promise<boolean> {
  if (!host.inspect || !host.signalForeground) return false;
  const exit = new AbortController();
  if (exited !== undefined)
    runDetached(
      "foreground_exit",
      exited.then(() => exit.abort()),
    );
  let first = true;
  let signal: "SIGTERM" | "SIGKILL" | undefined = "SIGTERM";
  while (!exit.signal.aborted) {
    const present = first || host.online ? await foregroundPresent(host, record) : undefined;
    first = false;
    if (present === false || exit.signal.aborted) return true;
    if (!present || !signal) {
      await waitForExitOrDeadline(scheduler, TERMINAL_FOREGROUND_INTERVAL_MS, exit.signal);
      continue;
    }
    host.signalForeground(pid, signal);
    if (signal === "SIGKILL") {
      signal = undefined;
      continue;
    }
    signal = "SIGKILL";
    await waitForExitOrDeadline(scheduler, TERMINAL_FOREGROUND_GRACE_MS, exit.signal);
  }
  return true;
}
