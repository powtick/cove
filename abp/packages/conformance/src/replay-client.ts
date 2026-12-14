import { type BridgeInput, type BridgeOutput, previewTargetKey } from "@agent-bridge/bridge";
import { isJsonObject } from "@agent-bridge/protocol";
import { encodeRpc, FrameDecoder, FrameKind, type Message, parsePacket } from "@agent-bridge/wire";

/** Only the complete, single RPC frames a recorder sends can be rebound. */
function singleMessage(bytes: Uint8Array): Message | undefined {
  const decoder = new FrameDecoder();
  const { frames, error } = decoder.push(bytes);
  const frame = frames[0];
  if (error || decoder.buffered || frames.length !== 1 || frame?.kind !== FrameKind.Rpc) return;
  const packet = parsePacket(frame.payload);
  if (packet.ok && packet.value.kind === "single") return packet.value.message;
}

/** A recorded client echoes identifiers that the replay's event and raw record numbers may have shifted. */
export function replayClientInput(input: Extract<BridgeInput, { type: "client_bytes" }>, outputs: readonly BridgeOutput[]): BridgeInput {
  const request = singleMessage(input.bytes);
  if (request?.kind !== "request" || !isJsonObject(request.params)) return input;
  const { params, method } = request;
  const { session, token, interaction, occurrence } = params;
  if (typeof session !== "string") return input;
  if ((method === "session/fork" || method === "session/rewind") && typeof token === "string") {
    const key = previewTargetKey(method, token);
    if (!key) return input;
    for (let i = outputs.length - 1; i >= 0; i--) {
      const out = outputs[i]!;
      if (out.type !== "client_send" || out.conn !== input.conn || out.session !== session) continue;
      const reply = singleMessage(out.bytes);
      if (reply?.kind !== "response" || !("result" in reply) || !isJsonObject(reply.result)) continue;
      const current = reply.result.token;
      if (typeof current !== "string" || previewTargetKey(method, current) !== key) continue;
      return current === token ? input : { ...input, bytes: encodeRpc({ ...request, params: { ...params, token: current } }) };
    }
  }
  if (method === "interaction/respond" && typeof interaction === "string" && typeof occurrence === "string" && occurrence.startsWith(`${interaction}#`)) {
    // Screen interactions have a rule, a raw record number and an occurrence ordinal.
    const key = (id: string) => id.replace(/-\d+(#\d+)$/, "$1");
    const recorded = key(occurrence);
    if (recorded === occurrence) return input;
    for (let i = outputs.length - 1; i >= 0; i--) {
      const out = outputs[i]!;
      if (out.type !== "store_interaction" || out.session !== session) continue;
      const current = out.interaction;
      if (current.source?.channel !== "screen" || key(current.occurrence) !== recorded) continue;
      if (current.state !== "pending" || current.id === interaction) return input;
      return { ...input, bytes: encodeRpc({ ...request, params: { ...params, interaction: current.id, occurrence: current.occurrence } }) };
    }
  }
  return input;
}
