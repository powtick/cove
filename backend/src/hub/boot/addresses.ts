// Direct installs sample their interfaces. Containers get snapshots from the authenticated host node.
import { watchNetwork } from "../../platform/network.js";
import type { DetachedErrorSink } from "../../shared/detached.js";
import { readJsonFile, writeJsonAtomic } from "../../shared/json-file.js";
import { NetworkHostsSchema } from "../../shared/schemas/network.js";
import type { HubApp } from "../app.js";
import { readSettings } from "../db/repos/settings.js";
import type { HubIdentity } from "../handlers/context.js";
import { hubAddresses } from "../routes.js";
import { addressesOf, discoversInterfaces, type HubConfig, localAddress } from "./config.js";
import type { HubMachine } from "./start.js";

/** The listener may receive its port after the hub has been assembled. All consumers share the live list. */
export async function prepareAddresses(config: HubConfig, machine: Pick<HubMachine, "scheduler" | "readNetworkHosts">, identity: Omit<HubIdentity, "addrs">, cache: string) {
  const discover = discoversInterfaces(config);
  const docker = discover && identity.install === "docker";
  // A restarting container can receive connections before its host node reconnects.
  const saved = docker ? await readJsonFile(cache, NetworkHostsSchema) : undefined;
  const hosts = saved?.ok ? saved.value : discover && !docker ? await machine.readNetworkHosts() : [];
  const hub = { ...identity, ...(config.relay_addr && { relay_addr: config.relay_addr }), addrs: addressesOf(config, hosts) };
  let update: ((hosts: string[]) => Promise<void>) | undefined;
  return {
    hub,
    onHostAddresses: docker ? async (hosts: string[]) => update?.(hosts) : undefined,
    startAdvertising(port: number, app: HubApp, onError: DetachedErrorSink) {
      const bound = { ...config, listen: { ...config.listen, port } };
      hub.addrs = addressesOf(bound, hosts);
      if (!discover) return () => undefined;
      async function publish(next: string[]) {
        const addrs = addressesOf(bound, next);
        if (addrs[0] === localAddress(bound.listen) && addrs.every((a) => a === addrs[0] || a === bound.relay_addr)) return;
        if (addrs.length === hub.addrs.length && addrs.every((addr, i) => hub.addrs[i] === addr)) return;
        hub.addrs = addrs;
        app.registry.broadcast({ type: "addrs_changed", ...hubAddresses(hub), fingerprint: hub.fingerprint });
        if (docker) await writeJsonAtomic(cache, next).catch((error: unknown) => onError("host_address_cache", error));
        if (await readSettings(app.gateway.deps.db)) await app.gateway.publisher.domain();
      }
      if (docker) {
        update = publish;
        return () => {
          update = undefined;
        };
      }
      return watchNetwork({ scheduler: machine.scheduler, initial: hosts, read: machine.readNetworkHosts, publish, onError }).stop;
    },
  };
}
