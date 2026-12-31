// The node's one way to its hub. The control connection tries direct addresses first and the first that answers is
// kept until it has to be opened again; every other link, download and upload goes to that same address.
import { CLIENT_ROUTES, NODE_ROUTES } from "../../ops/http.js";
import { DirectRecovery, raceRoutes } from "../../ops/routes.js";
import type { Clock, Scheduler } from "../../platform/clock.js";
import { type NodeDownloadResponse, type NodeHttpClient, type NodeUploadRequest, type NodeUploadResponse, PartialBody } from "../../platform/http.js";
import type { WsConnection, WsDialer } from "../../platform/socket.js";
import { HUB_DOWNLOAD_RETRY_MS, HUB_DOWNLOAD_STALL_MS } from "../../shared/constants.js";
import { runDetached } from "../../shared/detached.js";
import { errorCodeForLog, type Logger, noopLogger } from "../../shared/log.js";
import type { IdentityStore } from "../storage/identity.js";

export interface HubClientOptions {
  readonly dialer: WsDialer;
  readonly http: NodeHttpClient;
  readonly identity: Pick<IdentityStore, "current">;
  readonly clock: Clock;
  readonly scheduler: Scheduler;
  readonly log?: Logger;
}

export interface HubDownloadOptions {
  /** For public files: the node's credential stays out of the request. */
  readonly anonymous?: boolean;
  /** Goes on where it broke off, at the address of that moment. Only for files the hub can serve from any byte. */
  readonly resume?: boolean;
}

export type HubUpload = Omit<NodeUploadRequest, "url" | "bearerToken" | "fingerprint">;

/** No address has answered yet, or the node has left its domain. */
export class HubUnreachable extends Error {
  readonly code = "host_unreachable";

  constructor() {
    super("the hub has not answered at any address");
  }
}

/** Every address failed; `failures` says how, by address. */
export class HubDialError extends Error {
  constructor(readonly failures: Readonly<Record<string, string>>) {
    super("the hub answers at none of its addresses");
  }
}

/** A hub address is `host:port`, `[::1]:47600` or a whole URL; TLS unless the URL says otherwise. */
function hubUrl(addr: string, path: string, scheme: "https" | "wss"): string {
  const base = new URL(addr.includes("://") ? addr : `${scheme}://${addr}`);
  const url = new URL(path, "https://hub");
  const secure = base.protocol === "https:" || base.protocol === "wss:";
  base.protocol = secure ? `${scheme}:` : `${scheme.slice(0, -1)}:`;
  base.pathname = url.pathname;
  base.search = url.search;
  base.hash = "";
  return base.toString();
}

export class HubClient {
  readonly #o: HubClientOptions;
  readonly #log: Logger;
  #addr: string | undefined;
  readonly recovery: DirectRecovery;
  #control?: WsConnection;

  constructor(options: HubClientOptions) {
    this.#o = options;
    const clock = { now: () => options.clock.now(), after: (ms: number, fn: () => void) => options.scheduler.scheduleOnce(fn, ms).cancel };
    this.recovery = new DirectRecovery(clock, () => this.#control?.close(1000, "direct_available"), runDetached);
    this.#log = options.log ?? noopLogger;
  }

  /** The address in use. It outlives its control connection, until the next one has found an address. */
  get addr(): string | undefined {
    return this.#o.identity.current && this.#addr;
  }

  watchDirect(): boolean {
    const hub = this.#o.identity.current?.hub;
    if (!hub?.relay_addr || hub.relay_addr !== this.addr || hub.addrs.length < 2) {
      this.recovery.stop();
      return false;
    }
    this.recovery.watch(
      JSON.stringify(hub),
      hub.addrs.filter((addr) => addr !== hub.relay_addr),
      async (addr, signal) => {
        const get = async (path: string) => {
          signal.throwIfAborted();
          const res = await this.#o.http.download({ url: hubUrl(addr, path, "https"), fingerprint: hub.fingerprint, signal });
          if (res.status !== 200 || !res.bytes) throw new HubUnreachable();
          return JSON.parse(new TextDecoder().decode(res.bytes));
        };
        const health = NODE_ROUTES["GET /healthz"];
        health.response.parse(await get(health.path));
        const info = CLIENT_ROUTES["GET /auth/info"];
        if (info.response.parse(await get(info.path)).hub_id !== hub.id) throw new HubUnreachable();
      },
    );
    return true;
  }
  async connect(addrs: readonly string[], fingerprint: string): Promise<WsConnection> {
    const bearerToken = this.#o.identity.current?.credential;
    if (bearerToken === undefined) throw new HubUnreachable();
    const failures: Record<string, string> = {};
    const { fallback } = this.#o.identity.current?.hub ?? {};
    try {
      return await this.#race(addrs, bearerToken, fingerprint, failures);
    } catch {
      if (fallback && !addrs.includes(fallback)) return this.#race([fallback], bearerToken, fingerprint, failures);
      throw new HubDialError(failures);
    }
  }

  async #race(addrs: readonly string[], bearerToken: string, fingerprint: string, failures: Record<string, string>): Promise<WsConnection> {
    try {
      const winner = await raceRoutes(addrs, this.#o.identity.current?.hub.relay_addr, this.recovery.clock, async (addr, signal) => ({
        addr,
        link: await this.#o.dialer.dial({ url: hubUrl(addr, "/node", "wss"), bearerToken, fingerprint, signal }),
      }));
      this.#addr = winner.addr;
      this.#control = winner.link;
      return winner.link;
    } catch (error) {
      if (!(error instanceof AggregateError)) throw error;
      [...new Set(addrs)].forEach((addr, i) => {
        failures[addr] = errorCodeForLog(error.errors[i], "control_dial_failed");
      });
      throw new HubDialError(failures);
    }
  }

  /** Opens another WebSocket next to the control connection. */
  async dial(path: string): Promise<WsConnection> {
    const { addr, bearerToken, fingerprint } = this.#target();
    return this.#o.dialer.dial({ url: hubUrl(addr, path, "wss"), bearerToken, fingerprint });
  }

  async upload(path: string, request: HubUpload): Promise<NodeUploadResponse> {
    const { addr, bearerToken, fingerprint } = this.#target();
    if (!this.#o.http.upload) throw new Error("this transport cannot upload");
    const release = this.recovery.hold();
    try {
      return await this.#o.http.upload({ ...request, url: hubUrl(addr, path, "https"), bearerToken, fingerprint });
    } finally {
      release();
    }
  }

  download(path: string, options?: HubDownloadOptions): Promise<NodeDownloadResponse> {
    return this.#download(path, options).finally(this.recovery.hold());
  }

  async #download(path: string, { anonymous = false, resume = false }: HubDownloadOptions = {}): Promise<NodeDownloadResponse> {
    const { clock, http } = this.#o;
    const partial = resume ? new PartialBody() : undefined;
    let received = 0;
    let progressAt = clock.now();
    for (;;) {
      const { addr, bearerToken, fingerprint } = this.#target();
      try {
        return await http.download({ url: hubUrl(addr, path, "https"), fingerprint, ...(!anonymous && { bearerToken }), ...(partial && { partial }) });
      } catch (error) {
        if (!partial) throw error;
        // Beyond what was there before: a hub that starts the file over each time makes no progress.
        if (partial.size > received) {
          received = partial.size;
          progressAt = clock.now();
        }
        const stalled = clock.now() - progressAt >= HUB_DOWNLOAD_STALL_MS;
        this.#log.warn("hub_download_broken", { addr, received: partial.size, retry: !stalled, code: errorCodeForLog(error, "download_failed") });
        if (stalled) throw error;
      }
      await new Promise<void>((resolve) => this.#o.scheduler.scheduleOnce(resolve, HUB_DOWNLOAD_RETRY_MS));
    }
  }

  #target(): { readonly addr: string; readonly bearerToken: string; readonly fingerprint: string } {
    const identity = this.#o.identity.current;
    if (this.#addr === undefined || !identity) throw new HubUnreachable();
    return { addr: this.#addr, bearerToken: identity.credential, fingerprint: identity.hub.fingerprint };
  }
}
