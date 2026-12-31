// Address updates are independent of a control socket's lifetime. Only the Docker host publishes its interfaces.
import { watchNetwork } from "../../platform/network.js";
import { runDetached } from "../../shared/detached.js";
import { errorCodeForLog } from "../../shared/log.js";
import { isLoopbackEndpoint } from "../../shared/schemas/network.js";
import type { ControlLinkOptions } from "./control.js";
import type { ControlOutput } from "./control-machine.js";

export class NodeRoutes {
  network: ReturnType<typeof watchNetwork> | undefined;
  #failed = false;
  constructor(
    private readonly options: ControlLinkOptions,
    private readonly report: (hosts: string[]) => void,
  ) {}
  stop() {
    this.options.hub.recovery.stop();
    if (this.network) runDetached("stop_network", this.network.stop());
    this.network = undefined;
  }
  watch(host = false) {
    const { hub, scheduler, readNetworkHosts: read, log } = this.options;
    if (!hub.watchDirect() && !host) return this.stop();
    if (!read || this.network) return;
    let sampled = false;
    this.network = watchNetwork({
      scheduler,
      read,
      publish: (hosts) => {
        if (host) this.report(hosts);
        if (sampled) hub.recovery.changed();
        sampled = true;
      },
      onError: () => log?.warn("host_addresses_failed"),
    });
  }
  persist({ addrs, fingerprint, relay_addr }: Extract<ControlOutput, { type: "persist_hub" }>, host = false) {
    const { hub, identity, log } = this.options;
    const saved = identity.current?.hub;
    const active = hub.addr;
    const local = host && addrs.some(isLoopbackEndpoint);
    const fallback = !local && active && saved?.fingerprint === fingerprint && !addrs.includes(active) ? active : undefined;
    if (
      !this.#failed &&
      saved?.fingerprint === fingerprint &&
      saved.relay_addr === relay_addr &&
      saved.fallback === fallback &&
      saved.addrs.length === addrs.length &&
      addrs.every((a, i) => a === saved.addrs[i])
    )
      return;
    this.#failed = false;
    runDetached("persist_hub", identity.updateHub(addrs, fingerprint, fallback, relay_addr), (_, error) => {
      this.#failed = true;
      log?.warn("persist_hub_failed", { code: errorCodeForLog(error, "write_failed") });
    });
    this.watch(host);
  }
}
