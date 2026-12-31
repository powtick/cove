// One public address list for invitations, enrollment, subscriptions and node control frames.
import type { HubIdentity } from "./handlers/context.js";

export function hubAddresses({ addrs, relay_addr }: Pick<HubIdentity, "addrs" | "relay_addr">) {
  return { addrs: [...addrs], ...(relay_addr && { relay_addr }) };
}

export function hubTarget(hub: Pick<HubIdentity, "id" | "fingerprint" | "addrs" | "relay_addr">) {
  return { hub_id: hub.id, fingerprint: hub.fingerprint, ...hubAddresses(hub) };
}
