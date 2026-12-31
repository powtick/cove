// Dials `/node/link/{link}` WebSockets for hub-initiated `bridge` and `store` links.
import type { Bridge, Clients, ShippedStore } from "@agent-bridge/bridge";
import { PendingWrites, ROUTE_WRITES } from "../../ops/index.js";

import type { WsConnection } from "../../platform/socket.js";
import { runDetached } from "../../shared/detached.js";
import { type Logger, noopLogger } from "../../shared/log.js";
import type { HubClient } from "./hub-client.js";

export interface LinkManagerOptions {
  readonly hub: Pick<HubClient, "dial"> & Partial<Pick<HubClient, "recovery">>;
  readonly store: ShippedStore;
  readonly getBridge: () => Bridge | undefined;
  readonly onStoreLinked?: () => void;
  readonly log?: Logger;
}

interface ActiveLink {
  readonly kind: "bridge" | "store";
  readonly conn: WsConnection;
  readonly writes: PendingWrites | undefined;
}

export class LinkManager {
  readonly #hub: LinkManagerOptions["hub"];
  readonly #store: ShippedStore;
  readonly #getBridge: () => Bridge | undefined;
  readonly #onStoreLinked: (() => void) | undefined;
  readonly #log: Logger;
  readonly #links = new Map<string, ActiveLink>();

  constructor(options: LinkManagerOptions) {
    this.#hub = options.hub;
    this.#store = options.store;
    this.#getBridge = options.getBridge;
    this.#onStoreLinked = options.onStoreLinked;
    this.#log = options.log ?? noopLogger;
  }

  /** ABP `Clients` adapter wired to `bridge` links opened by the hub. */
  bridgeClients(): Clients {
    return {
      send: (conn, bytes) => {
        const active = this.#links.get(conn);
        if (active?.kind === "bridge") {
          active.conn.sendBinary(bytes);
          active.writes?.observe(bytes, false);
        }
      },
      close: (conn, reason) => {
        this.close(conn, reason);
      },
    };
  }

  get activeCount(): number {
    return this.#links.size;
  }

  async open(link: string, kind: "bridge" | "store"): Promise<void> {
    if (this.#links.has(link)) {
      this.close(link, "replaced");
    }
    const conn = await this.#hub.dial(`/node/link/${encodeURIComponent(link)}`);
    const writes = kind === "bridge" && this.#hub.recovery ? new PendingWrites(this.#hub.recovery, ROUTE_WRITES) : undefined;
    const entry: ActiveLink = { kind, conn, writes };
    this.#links.set(link, entry);

    if (kind === "store") {
      this.#wireStoreLink(link, conn);
    } else {
      this.#wireBridgeLink(link, conn);
    }
  }

  close(link: string, reason = "closed"): void {
    const active = this.#links.get(link);
    if (!active) return;
    this.#links.delete(link);
    active.conn.close(1000, reason);
    active.writes?.close();
    if (active.kind === "store") {
      this.#store.disconnected();
    } else {
      const bridge = this.#getBridge();
      if (bridge) runDetached("bridge_client_closed", bridge.onClientClosed(link));
    }
  }

  closeAll(reason = "control_disconnected"): void {
    for (const link of [...this.#links.keys()]) {
      this.close(link, reason);
    }
  }

  #wireStoreLink(link: string, conn: WsConnection): void {
    this.#store.connected(
      (bytes) => {
        if (this.#links.get(link)?.conn === conn) {
          conn.sendBinary(bytes);
        }
      },
      // The store gave the link up. Left open, the hub would wait out its heartbeat before it asks for another.
      () => {
        if (this.#links.get(link)?.conn === conn) this.close(link, "store_link_dropped");
      },
    );
    conn.onBinary((bytes) => {
      if (this.#links.get(link)?.conn === conn) {
        const wasLinked = this.#store.linked;
        this.#store.received(bytes);
        if (!wasLinked && this.#store.linked) {
          const bridge = this.#getBridge();
          if (bridge) runDetached("bridge_store_connected", bridge.storeConnected());
          this.#onStoreLinked?.();
        }
      }
    });
    conn.onClose(() => {
      if (this.#links.get(link)?.conn !== conn) return;
      this.#links.delete(link);
      this.#store.disconnected();
    });
  }

  #wireBridgeLink(link: string, conn: WsConnection): void {
    const bridge = this.#getBridge();
    if (!bridge) {
      this.#log.warn("bridge_link_without_bridge", { link });
      this.close(link, "bridge_not_ready");
      return;
    }
    runDetached("bridge_client_connected", bridge.onClientConnected(link));
    conn.onBinary((bytes) => {
      if (this.#links.get(link)?.conn === conn) {
        this.#links.get(link)?.writes?.observe(bytes, true);
        runDetached("bridge_client_bytes", bridge.onClientBytes(link, bytes));
      }
    });
    conn.onClose(() => {
      if (this.#links.get(link)?.conn !== conn) return;
      this.#links.get(link)?.writes?.close();
      this.#links.delete(link);
      runDetached("bridge_client_closed", bridge.onClientClosed(link));
    });
  }
}
