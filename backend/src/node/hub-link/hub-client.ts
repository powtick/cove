// The node's one way to its hub. The control connection tries every address at once and the first that answers is
// kept until it has to be opened again; every other link, download and upload goes to that same address.
import type { Clock, Scheduler } from "../../platform/clock.js";
import { type NodeDownloadResponse, type NodeHttpClient, type NodeUploadRequest, type NodeUploadResponse, PartialBody } from "../../platform/http.js";
import type { WsConnection, WsDialer } from "../../platform/socket.js";
import { HUB_DOWNLOAD_RETRY_MS, HUB_DOWNLOAD_STALL_MS } from "../../shared/constants.js";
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

  constructor(options: HubClientOptions) {
    this.#o = options;
    this.#log = options.log ?? noopLogger;
  }

  /** The address in use. It outlives its control connection, until the next one has found an address. */
  get addr(): string | undefined {
    return this.#o.identity.current && this.#addr;
  }

  /** Opens the control connection: all addresses at once, and the first to answer becomes the address in use. */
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
    const attempts = addrs.map((addr) => ({ addr, abort: new AbortController() }));
    let winner: AbortController | undefined;
    try {
      return await Promise.any(
        attempts.map(async ({ addr, abort }) => {
          try {
            const conn = await this.#o.dialer.dial({ url: hubUrl(addr, "/node", "wss"), bearerToken, fingerprint, signal: abort.signal });
            if (winner === undefined) {
              winner = abort;
              this.#addr = addr;
              return conn;
            }
            conn.close(1000, "superseded");
          } catch (error) {
            failures[addr] = errorCodeForLog(error, "control_dial_failed");
            throw error;
          }
          throw new Error("another address answered first");
        }),
      );
    } catch {
      throw new HubDialError(failures);
    } finally {
      for (const { abort } of attempts) if (abort !== winner) abort.abort();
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
    return this.#o.http.upload({ ...request, url: hubUrl(addr, path, "https"), bearerToken, fingerprint });
  }

  async download(path: string, { anonymous = false, resume = false }: HubDownloadOptions = {}): Promise<NodeDownloadResponse> {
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
