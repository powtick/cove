// A client: the engine is a state machine; the client owns the transport and the clock.
import { ClientEngine, type ClientOutput } from "@agent-bridge/client";
import type { SessionSnapshot } from "@agent-bridge/protocol";

export interface Transport {
  write(bytes: Uint8Array): void;
}

export interface Ui {
  render(snapshot: SessionSnapshot): void;
  terminal(channel: number, bytes: Uint8Array): void;
}

export function follow(session: string, transport: Transport, ui: Ui) {
  // Declare what this client can show: transient status (who is typing, what the agent does).
  const engine = new ClientEngine({ capabilities: { "session.status@1": {} } });
  let inputs = 0;

  const handle = (outputs: ClientOutput[]): void => {
    for (const out of outputs) {
      switch (out.type) {
        case "send":
          transport.write(out.bytes);
          break;
        case "session_changed":
          ui.render(engine.session(out.session)!);
          break;
        case "terminal":
          ui.terminal(out.channel, out.bytes);
          break;
        case "resync": // missed events or a new epoch: subscribe again (after the cursor when given)
          handle(engine.command({ method: "session/subscribe", params: { session: out.session, ...(out.after ? { after: out.after } : {}), terminal: true } }));
          break;
        default:
          break;
      }
    }
  };

  handle(engine.initialize({ name: "my-client" }));
  handle(engine.command({ method: "session/subscribe", params: { session, terminal: true } }));

  return {
    engine,
    /** Bytes from the bridge. */
    received: (bytes: Uint8Array) => handle(engine.onBytes(bytes)),
    /** Call regularly with the current time. */
    tick: (nowMs: number) => handle(engine.tick(nowMs)),
    /** Submit normally when idle, with a native gesture when busy. */
    prompt(text: string, now = false): void {
      handle(engine.command({ method: "session/prompt", params: { session, input_id: `prompt-${++inputs}`, parts: [{ type: "text", text }], ...(now ? { when_busy: "steer" as const } : {}) } }));
    },
    /** Offer steering only when the session declares it. */
    steer(text: string): boolean {
      if (!("session.steering@1" in (engine.session(session)?.session.capabilities ?? {}))) return false;
      handle(engine.command({ method: "session/steer", params: { session, input_id: `steer-${++inputs}`, parts: [{ type: "text", text }] } }));
      return true;
    },
  };
}
