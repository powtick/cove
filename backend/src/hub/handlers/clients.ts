// `_cove/client/create_pairing|revoke|notify_prefs|set_notify_prefs` (docs/architecture/api.md §3.4, §3.8): the
// notification switches belong to the calling client.
import { connectLink, type OpParams, type OpResult } from "../../ops/index.js";
import { createPairingCode } from "../auth/pairing.js";
import { revokeOtherClient } from "../auth/revoke.js";
import { notifyPrefs } from "../db/repos/clients.js";
import { type Outcome, ok, refuse } from "../outcome.js";
import type { Caller, Handled, HandlerDeps } from "./context.js";

export async function clientRevoke(deps: HandlerDeps, caller: Caller, params: OpParams<"client/revoke">): Promise<Outcome<Handled<OpResult<"client/revoke">>>> {
  const out = await revokeOtherClient(deps, caller, params.client);
  if (!out.ok) return out;
  return ok({ result: {}, effects: { devices: [out.value.device], close_clients: [out.value.client] } });
}

export async function clientNotifyPrefs(deps: HandlerDeps, caller: Caller): Promise<Outcome<Handled<OpResult<"client/notify_prefs">>>> {
  if (caller.client === undefined) return refuse("forbidden");
  const prefs = await notifyPrefs(deps.db, caller.client);
  return prefs === undefined ? refuse("not_found") : ok({ result: { prefs } });
}

/** `client/create_pairing`: a new one-time code and the link holding it, for pairing another client. */
export async function clientCreatePairing(
  deps: HandlerDeps & { readonly randomBytes: (count: number) => Uint8Array },
  caller: Caller,
  params: OpParams<"client/create_pairing">,
): Promise<Outcome<Handled<OpResult<"client/create_pairing">>>> {
  if (!caller.client) return refuse("forbidden");
  const { code, expires_at } = await createPairingCode(deps, { client: caller.client, request_id: params.request_id });
  const link = connectLink({ hub_id: deps.hub.id, addrs: [...deps.hub.addrs], ...(deps.hub.lan_first && { lan_first: true }), fingerprint: deps.hub.fingerprint, code });
  return ok({ result: { code, link, expires_at: expires_at.toISOString() } });
}
