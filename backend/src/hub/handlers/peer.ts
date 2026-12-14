// Short-lived ABP clients keep peer inspection and raw terminal input independent of App subscriptions.
import { concatBytes, isJsonObject, METHODS, utf8Encode } from "@agent-bridge/protocol";
import { keyEncoder, ModeTracker, parseKeyPress, type TerminalModes } from "@agent-bridge/term";
import { type Frame, FrameKind, parsePacket } from "@agent-bridge/wire";
import type { OpParams } from "../../ops/index.js";
import { markDispatched, markUnknown } from "../db/repos/requests.js";
import type { HubSelf } from "../gateway/self.js";
import { ok, refuse } from "../outcome.js";
import type { CallRequest, HandlerDeps } from "./context.js";
import { nodeOutcome } from "./worktrees.js";

interface PeerPort {
  readonly peer: Pick<HubSelf, "scoped">;
}

export function peerGet(deps: PeerPort, session: string) {
  return deps.peer.scoped(async (client) => {
    const result = nodeOutcome(METHODS["session/subscribe"].result, await client.call("session/subscribe", { session, tail_turns: 0 }));
    if (!result.ok) return result;
    if (result.value.mode !== "snapshot") return refuse("internal");
    const { session: target, cursor, interactions, inputs, status } = result.value.snapshot;
    return ok({ result: { session: target, cursor, interactions, inputs, ...(status && { status }) } });
  });
}

export function peerKeys(deps: PeerPort & HandlerDeps, device: string, p: OpParams<"session/keys">, request?: CallRequest) {
  const modes = new ModeTracker();
  let dropped: string | undefined;
  const observe = (frame: Frame) => {
    if (frame.kind === FrameKind.TerminalOutput) modes.feed(frame.payload);
    if (frame.kind !== FrameKind.Rpc) return;
    const packet = parsePacket(frame.payload);
    if (!packet.ok || packet.value.kind !== "single") return;
    const msg = packet.value.message;
    if (msg.kind === "notification" && msg.method === "terminal/input_dropped" && isJsonObject(msg.params) && typeof msg.params.reason === "string") dropped = msg.params.reason;
  };
  return deps.peer.scoped(async (client) => {
    const target = { session: p.session };
    const attached = nodeOutcome(METHODS["terminal/attach"].result, await client.call("terminal/attach", target));
    if (!attached.ok) return attached;
    if (!attached.value.writable) return refuse("forbidden", { reason: "not_writable" });
    const bytes = encodeKeys(p.keys, modes.modes);
    if (!bytes.ok) return bytes;
    if (request) await markDispatched(deps.db, request.scope, request.request_id, device, deps.clock.now());
    // Keep the channel mapped until a reply from the same terminal leg follows the input.
    // Detaching here would discard a delayed input_dropped before it reaches this connection.
    const sent = await (async () => {
      try {
        await client.input(attached.value.channel, bytes.value);
        return await client.call("terminal/attach", target);
      } catch {
        return { kind: "lost" } as const;
      }
    })();
    if (dropped) return refuse("conflict", { reason: dropped });
    if (sent.kind !== "ok" && request) {
      await markUnknown(deps.db, request.scope, request.request_id, deps.clock.now());
      return refuse("result_unknown", { request_id: request.request_id });
    }
    const done = nodeOutcome(METHODS["terminal/attach"].result, sent);
    return done.ok ? ok({ result: {} }) : done;
  }, observe);
}

function encodeKeys(keys: readonly string[], modes: TerminalModes) {
  const parts: Uint8Array[] = [];
  for (const key of keys) {
    const press = parseKeyPress(key === "esc" ? "escape" : key);
    if (!press) parts.push(utf8Encode(key));
    else {
      const bytes = keyEncoder.encode(press, modes);
      if (!bytes.ok) return refuse("invalid_params", { reason: "unsupported_key" });
      parts.push(bytes.value);
    }
  }
  return ok(concatBytes(...parts));
}
