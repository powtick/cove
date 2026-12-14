import type { Cursor, JsonValue } from "@agent-bridge/protocol";
import { OPS, SESSION_EVENT_TYPES } from "../ops/index.js";
import type { Scheduler } from "../platform/clock.js";
import { CLI_WAIT_POLL_INTERVAL_MS } from "../shared/constants.js";
import type { CliError } from "./output.js";
import type { CliCaller } from "./wait.js";

export async function streamEvents(
  targets: readonly string[],
  context: { call: CliCaller; writeOut(line: string): void; scheduler: Scheduler; signal?: AbortSignal | undefined; fail(error: CliError): number },
) {
  const found = await resolveTargets(context.call, targets);
  if (!found.ok) return context.fail(found.error);
  const sessions = found.sessions;
  let cursor: Cursor | undefined;
  const line = (event: JsonValue) => context.writeOut(JSON.stringify(event) + "\n");
  while (!context.signal?.aborted) {
    const reply = await context.call.call("session/events", { ...(cursor && { cursor }), ...(sessions.length && { sessions }) });
    if (!reply.ok) return context.fail(reply.error);
    const page = OPS["session/events"].result.safeParse(reply.result);
    if (!page.success) return context.fail({ name: "internal", message: "invalid session event page" });
    if (!cursor || page.data.reset) line({ type: page.data.reset ? SESSION_EVENT_TYPES.reset : SESSION_EVENT_TYPES.ready, cursor: page.data.cursor });
    for (const event of page.data.items) line(event);
    cursor = page.data.cursor;
    if (!page.data.more && !context.signal?.aborted)
      await new Promise<void>((resolve) => {
        const done = () => {
          timer.cancel();
          context.signal?.removeEventListener("abort", done);
          resolve();
        };
        const timer = context.scheduler.scheduleOnce(done, CLI_WAIT_POLL_INTERVAL_MS);
        context.signal?.addEventListener("abort", done, { once: true });
      });
  }
  return 0;
}

async function resolveTargets(call: CliCaller, targets: readonly string[]): Promise<{ ok: true; sessions: string[] } | { ok: false; error: CliError }> {
  const sessions: string[] = [];
  for (const session of new Set(targets)) {
    const reply = await call.call("session/get", { session });
    if (!reply.ok) return reply;
    const snapshot = OPS["session/get"].result.safeParse(reply.result);
    if (!snapshot.success) return { ok: false, error: { name: "internal", message: "invalid session snapshot" } };
    sessions.push(snapshot.data.session.id);
  }
  return { ok: true, sessions };
}
