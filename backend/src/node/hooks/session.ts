// The bridge can hold a permission hook until a remote answer arrives. Offline, release the agent immediately.
import type { Bridge, HookHttpResponse } from "@agent-bridge/bridge";
import { utf8Decode, utf8Encode } from "@agent-bridge/protocol";
import { runDetached } from "../../shared/detached.js";
import type { CliHookReply } from "../../shared/schemas/cli-socket.js";

const noDecision: HookHttpResponse = { status: 200, headers: {}, body: new Uint8Array() };

export async function deliverSessionHook(bridge: Pick<Bridge, "onSessionHook">, online: boolean, session: string, body: string): Promise<CliHookReply> {
  const hook = bridge.onSessionHook(session, utf8Encode(body));
  if (!online) runDetached("offline_hook_fallback", hook);
  const reply = await (online ? hook : Promise.race([hook, Promise.resolve(noDecision)]));
  return { status: reply.status, body: utf8Decode(reply.body) };
}
