import type { Scheduler, TimerHandle } from "../../platform/clock.js";
import type { WsConnection } from "../../platform/socket.js";
import { HUB_CONTROL_PING_MS } from "../../shared/constants.js";

/**
 * Pings `conn` and calls `silent` once two pings brought nothing back. The address in use stays until the control
 * connection ends, so a silent end must not go unnoticed: a changed network drops packets without a word, and TCP
 * alone can take a quarter of an hour to say so. Nothing is watched on a transport without pings.
 */
export function watchHeartbeat(conn: WsConnection, scheduler: Scheduler, silent: () => void): TimerHandle | undefined {
  if (!conn.ping || !conn.onActivity) return undefined;
  let unanswered = 0;
  conn.onActivity(() => {
    unanswered = 0;
  });
  const timer = scheduler.scheduleEvery(() => {
    if (unanswered < 2) {
      unanswered++;
      conn.ping?.();
      return;
    }
    timer.cancel();
    silent();
  }, HUB_CONTROL_PING_MS);
  return timer;
}
