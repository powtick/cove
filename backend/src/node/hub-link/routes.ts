// Address announcements, durable last resort and return from a relay. A probe never carries a node credential.
import type { Scheduler, TimerHandle } from "../../platform/clock.js";
import { watchNetwork } from "../../platform/network.js";
import type { WsConnection } from "../../platform/socket.js";
import { LAN_RECHECK_MS } from "../../shared/constants.js";
import { runDetached } from "../../shared/detached.js";
import { errorCodeForLog, type Logger } from "../../shared/log.js";
import type { ControlLinkOptions } from "./control.js";
import type { ControlOutput } from "./control-machine.js";
import { watchHeartbeat } from "./heartbeat.js";

export class NodeRoutes {
  #failed = false;
  #timer: TimerHandle | undefined;
  #checking = false;
  #changes: ReturnType<typeof watchNetwork> | undefined;
  #lan: string | undefined;

  constructor(
    private readonly options: Pick<ControlLinkOptions, "hub" | "identity" | "scheduler" | "readNetworkHosts">,
    private readonly log: Logger,
    private readonly canMove: () => boolean,
    private readonly adopt: (socket: WsConnection) => void,
  ) {}

  save({ addrs, fingerprint, lanFirst }: Extract<ControlOutput, { type: "persist_hub" }>, host: boolean) {
    const saved = this.options.identity.current?.hub;
    const active = this.options.hub.addr;
    const fallback = !host && active && saved?.fingerprint === fingerprint && !addrs.includes(active) ? active : undefined;
    if (
      !this.#failed &&
      saved?.fingerprint === fingerprint &&
      saved.fallback === fallback &&
      !!saved.lan_first === lanFirst &&
      saved.addrs.length === addrs.length &&
      addrs.every((addr, i) => addr === saved.addrs[i])
    )
      return;
    this.#failed = false;
    runDetached("persist_hub", this.options.identity.updateHub(addrs, fingerprint, fallback, lanFirst), (_, error) => {
      this.#failed = true;
      this.log.warn("persist_hub_failed", { code: errorCodeForLog(error, "write_failed") });
    });
  }

  async idle() {
    await this.#changes?.idle();
  }

  report(send: (hosts: string[]) => void) {
    this.stop();
    const { readNetworkHosts: read, scheduler } = this.options;
    if (read) this.#changes = watchNetwork({ scheduler, read, publish: send, onError: () => this.log.warn("host_addresses_failed") });
  }

  watch() {
    const saved = this.options.identity.current?.hub;
    const lan = saved?.lan_first ? saved.addrs[0] : undefined;
    if (!lan || lan === this.options.hub.addr) {
      if (this.#timer) this.stop();
      return;
    }
    if (lan === this.#lan) return;
    this.stop();
    this.#lan = lan;
    if (this.options.readNetworkHosts) {
      let initial = true;
      this.#changes = watchNetwork({
        scheduler: this.options.scheduler,
        read: this.options.readNetworkHosts,
        publish: () => {
          if (!initial) this.check();
          initial = false;
        },
        onError: () => this.log.warn("network_change_check_failed"),
      });
    }
    this.#timer = this.options.scheduler.scheduleEvery(() => this.check(), LAN_RECHECK_MS);
  }

  stop() {
    if (this.#changes) runDetached("stop_network", this.#changes.stop());
    this.#changes = undefined;
    this.#timer?.cancel();
    this.#timer = undefined;
    this.#lan = undefined;
  }

  check() {
    const lan = this.#lan;
    const timer = this.#timer;
    if (!timer || this.#checking || !lan || !this.canMove()) return;
    this.#checking = true;
    const valid = () => timer === this.#timer && this.canMove();
    runDetached(
      "lan_check",
      this.options.hub.tryLan(lan, valid, this.adopt).finally(() => {
        this.#checking = false;
      }),
      () => this.log.info("lan_unreachable"),
    );
  }
}

/** The hub retires a replaced control socket. Its late close must not take down the new socket or its bridge links. */
export function observeSocket(conn: WsConnection, scheduler: Scheduler, current: () => boolean, receive: (text: string) => void, lost: (reason?: string) => void) {
  conn.onText((text) => {
    if (current()) receive(text);
  });
  conn.onClose((info) => {
    if (current()) lost(info.reason);
  });
  return watchHeartbeat(conn, scheduler, () => {
    if (!current()) return;
    lost("heartbeat_timeout");
    conn.close(1001, "heartbeat_timeout");
  });
}
