import { type IdleSample, type PushTiming, PushTimingSchema } from "../shared/presence";

// The domains and their connections, as the main process serves them to the window (ipc.ts): pair with a
// connect link's one-time code (which joins), leave, keep a connection per domain. Credentials go from the
// store to a request and back, never into anything this returns or emits.

import { parseConnectLink } from "@cove/backend/ops";
import type { DomainInfo, DomainView, DownloadedFile, DownloadInput, HubFailure, HubResult, LinkState, LocalSendNotice, UploadedFile } from "../shared/bridge";
import { reportDetached } from "../shared/detached";
import { type Clock, Connection, checkVersion, type Dial } from "./connection";
import type { DomainStore } from "./domains";
import type { SaveTarget, UploadInput } from "./files";
import { type AuthInfo, type CoveClientInfo, HubHttpError, HubResponseError, type HubTarget } from "./http";
import type { NoticeBoard } from "./notices";
import { type NotifyDial, NotifyStream } from "./notify";
import { PinError, parseAddr } from "./pin";
import { firstRoute, HubRoute, RejectedHub, type RouteOptions } from "./routes";
import type { AppUpdater } from "./update";

/** The network as the hub service uses it; http.ts and files.ts in the app, a stand-in in tests. */
export interface HubNet extends Dial, NotifyDial {
  network?(): string;
  pair(target: HubTarget, body: { code: string; client: CoveClientInfo }): Promise<{ credential: string; client_id: string; device_id: string }>;
  logout(target: HubTarget, credential: string): Promise<void>;
  uploadFile(target: HubTarget, credential: string, input: UploadInput): Promise<UploadedFile>;
  downloadFile(target: HubTarget, credential: string, ref: string, source?: "workspace", save?: SaveTarget): Promise<DownloadedFile>;
}

export interface HubOptions {
  readonly store: DomainStore;
  readonly net: HubNet;
  readonly clock: Clock;
  readonly random: () => number;
  readonly appVersion: string;
  readonly updates?: Pick<AppUpdater, "observe" | "forget" | "beginPairing" | "dismissPairing">;
  /** This client as /auth/pair wants it described. */
  readonly client: () => CoveClientInfo;
  /** The system notifications every domain's /notify keeps. */
  readonly notices: Pick<NoticeBoard, "sync" | "posted" | "withdrawn" | "forget" | "showLocal" | "withdrawLocal">;
  readonly emit: {
    state(hubId: string, state: LinkState): void;
    frame(hubId: string, link: number, bytes: Uint8Array): void;
  };
}

/** The failure to tell the window, without anything a request carried. */
export function failureOf(error: unknown): HubFailure {
  if (error instanceof HubHttpError) return { name: error.error ?? `http_${error.status}`, status: error.status, data: error.data };
  if (error instanceof RejectedHub) {
    const { reason: name, info } = error;
    if (name === "client_outdated") return { name, data: { min_version: info.min_client.desktop } };
    if (name === "hub_outdated") return { name, data: { hub_version: info.hub_version } };
    return { name };
  }
  if (error instanceof PinError) return { name: "pin_mismatch" };
  if (error instanceof HubResponseError) return { name: "bad_response" };
  return { name: "unreachable" };
}

const fail = (name: string, data?: Readonly<Record<string, unknown>>): { ok: false; error: HubFailure } => ({
  ok: false,
  error: data ? { name, data } : { name },
});

export class Hub {
  readonly #o: HubOptions;
  readonly #connections = new Map<string, Connection>();
  /** The latest system idle sample, sent to each stream once it has synced. */
  #network?: string;
  #idle: IdleSample = { idle_ms: 0, input: false };
  /** Where each domain's hub is reached now: one address for its connection, its notices and every request. */
  readonly #addresses = new Map<string, HubRoute>();
  /** Each domain's /notify, while its hub has the push module on. */
  readonly #streams = new Map<string, NotifyStream>();

  constructor(options: HubOptions) {
    this.#o = options;
  }

  list(): DomainView[] {
    return this.#o.store.list().map((d) => ({ ...d, state: this.#connections.get(d.hub_id)?.state ?? { kind: "closed" } }));
  }

  /** Race read-only probes. Only the selected address receives a pairing code or a file operation. */
  async #probe(domain: Pick<DomainInfo, "hub_id" | "addrs" | "relay_addr" | "fingerprint">, pairing = false) {
    const result = await firstRoute(
      this.#o.store.routes(domain),
      this.#o.net,
      (target, info) => {
        if (pairing) {
          checkVersion(info, this.#o.appVersion, target);
          if (!info.setup_done) throw new RejectedHub("setup_not_done", info);
        }
        return undefined;
      },
      undefined,
      this.#o.clock,
    );
    if (result.ok) return result;
    const { errors } = result;
    throw errors.find((e) => e instanceof HubHttpError || e instanceof RejectedHub) ?? errors.find((e) => e instanceof PinError) ?? errors.at(-1);
  }

  /** The address of the open connection; one is looked for only while there is none. */
  async #target(domain: DomainInfo): Promise<HubTarget> {
    return this.#address(domain.hub_id).target ?? (await this.#probe(domain)).target;
  }

  #address(hubId: string): HubRoute {
    const existing = this.#addresses.get(hubId);
    if (existing) return existing;
    const route = new HubRoute(
      this.#o.clock,
      () => this.#watch(hubId),
      () => {
        const c = this.#connections.get(hubId);
        if (c?.state.kind === "connected") c.drop(c.state.link);
        else this.#streams.get(hubId)?.retryNow();
      },
    );
    this.#addresses.set(hubId, route);
    return route;
  }

  #watch(hubId: string) {
    const route = this.#address(hubId);
    const { net, store } = this.#o;
    const d = store.get(hubId);
    if (!d?.relay_addr || route.target?.addr !== d.relay_addr || !net.health) return route.recovery.stop();
    const health = net.health.bind(net);
    route.recovery.watch(
      JSON.stringify([d.fingerprint, d.addrs, d.relay_addr]),
      d.addrs.filter((a) => a !== d.relay_addr),
      async (addr, signal) => {
        const t = { addr, signal, fingerprint: d.fingerprint };
        try {
          await health(t);
          signal.throwIfAborted();
          const info = await net.info(t);
          if (info.hub_id !== hubId) throw new RejectedHub("wrong_hub", info);
        } catch (error) {
          const code = error instanceof Error && "code" in error ? error.code : undefined;
          if (
            !signal.aborted &&
            !(error instanceof RejectedHub || error instanceof HubHttpError || error instanceof PinError) &&
            !String(code).match(/^(ECONN|EHOST|ENET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN)/)
          )
            reportDetached("direct_probe", new Error(error instanceof HubResponseError ? "bad_response" : "probe_failed"));
          throw error;
        }
      },
    );
  }

  /** A connect link's target, checked against the hub it names (pinned TLS, GET /auth/info). */
  async #verifyLink(link: string): Promise<HubResult<{ hubId: string; addrs: string[]; relay_addr: string | undefined; target: HubTarget; info: AuthInfo; code: string }>> {
    const outdated = this.#o.updates?.beginPairing();
    const parsed = parseConnectLink(link.trim());
    if (!parsed.ok) return fail(parsed.reason === "newer" ? "link_newer" : "link_invalid");
    const { hub_id: hubId, fingerprint, code, relay_addr } = parsed.target;
    // `cove hub status` prints a link that only locates the hub: only one with a code can pair.
    if (code === undefined) return fail("link_invalid");
    const addrs = [...new Set(parsed.target.addrs.filter((a) => parseAddr(a) !== null))];
    if (addrs.length === 0 || (relay_addr && !addrs.includes(relay_addr))) return fail("link_invalid");
    try {
      const { target, info } = await this.#probe({ hub_id: hubId, addrs, relay_addr, fingerprint }, true);
      return { ok: true, value: { hubId, addrs, relay_addr, target, info, code } };
    } catch (error) {
      if (error instanceof RejectedHub && error.reason === "client_outdated" && error.target) outdated?.(error.target, error.info);
      return { ok: false, error: failureOf(error) };
    }
  }

  /**
   * Pairs this client with the hub a connect link points at (design/modules.md §5): checks the hub over a
   * pinned TLS socket, then trades the link's one-time code for a long-lived credential, sealed in
   * `DomainStore`, and opens its connection. A domain this App is already in is switched to, not paired again.
   */
  async pair(link: string): Promise<HubResult<{ domain: DomainInfo }>> {
    const verified = await this.#verifyLink(link);
    if (!verified.ok) return verified;
    const { hubId, addrs, relay_addr, target, info, code } = verified.value;
    const { fingerprint } = target;
    const joined = this.#o.store.get(hubId);
    if (joined?.fingerprint === fingerprint && joined.signed_in) {
      // Already paired here: the link's name and addresses are the freshest.
      const domain = this.#o.store.add({ hub_id: hubId, name: info.domain_name, addrs, relay_addr, fingerprint });
      this.#o.store.remember(hubId, target);
      this.#watch(hubId);
      this.#o.updates?.dismissPairing();
      this.#o.updates?.observe(target, info);
      this.open(hubId);
      return { ok: true, value: { domain } };
    }
    const clientId = this.#o.store.clientId(hubId);
    const client = { ...this.#o.client(), ...(clientId ? { client_id: clientId } : {}) };
    let paired: Awaited<ReturnType<HubNet["pair"]>>;
    try {
      paired = await this.#o.net.pair(target, { code, client });
    } catch (error) {
      return { ok: false, error: failureOf(error) };
    }
    this.#o.store.add({ hub_id: hubId, name: info.domain_name, addrs, relay_addr, fingerprint });
    this.#o.store.remember(hubId, target);
    await this.#o.store.saveCredential(hubId, paired.credential, { client_id: paired.client_id });
    this.#connections.get(hubId)?.close();
    this.#o.updates?.dismissPairing();
    this.#o.updates?.observe(target, info);
    // The new credential's hello says again whether to keep /notify (setPush).
    this.#streams.get(hubId)?.close();
    this.open(hubId);
    const domain = this.#o.store.get(hubId);
    if (!domain) return fail("not_found");
    return { ok: true, value: { domain } };
  }

  /** Revokes this client's credential on the hub if it can reach it, then forgets the domain either way. */
  async leave(hubId: string): Promise<HubResult<{ revoked: boolean }>> {
    const domain = this.#o.store.get(hubId);
    if (!domain) return fail("not_found");
    const open = this.#address(hubId).target;
    this.close(hubId);
    this.#connections.delete(hubId);
    this.#gone(hubId);
    const credential = this.#o.store.credential(hubId);
    let revoked = false;
    if (credential) {
      try {
        await this.#o.net.logout(open ?? (await this.#target(domain)), credential);
        revoked = true;
      } catch {
        // Unreachable or already revoked: the domain is forgotten all the same.
      }
    }
    this.#o.store.remove(hubId);
    return { ok: true, value: { revoked } };
  }

  /** Uploads an attachment to a joined domain using its sealed credential and pinned TLS target. */
  async uploadFile(input: { hub_id: string; name: string; mime: string; bytes: Uint8Array }, progress?: (offset: number) => void): Promise<HubResult<UploadedFile>> {
    const domain = this.#o.store.get(input.hub_id);
    if (!domain) return fail("not_found");
    const credential = this.#o.store.credential(input.hub_id);
    if (!credential) return fail("signed_out");
    const release = this.#address(input.hub_id).recovery.hold();
    try {
      const value = await this.#o.net.uploadFile(await this.#target(domain), credential, { name: input.name, mime: input.mime, bytes: input.bytes, progress });
      return { ok: true, value };
    } catch (error) {
      return { ok: false, error: failureOf(error) };
    } finally {
      release();
    }
  }

  /** Downloads an attachment from a joined domain using its sealed credential and pinned TLS target. */
  async downloadFile(input: DownloadInput, save?: SaveTarget): Promise<HubResult<DownloadedFile>> {
    const domain = this.#o.store.get(input.hub_id);
    if (!domain) return fail("not_found");
    const credential = this.#o.store.credential(input.hub_id);
    if (!credential) return fail("signed_out");
    const release = this.#address(input.hub_id).recovery.hold();
    try {
      const value = await this.#o.net.downloadFile(await this.#target(domain), credential, input.ref, input.source, save);
      return { ok: true, value };
    } catch (error) {
      return { ok: false, error: failureOf(error) };
    } finally {
      release();
    }
  }

  open(hubId: string): void {
    if (!this.#o.store.get(hubId)) return;
    this.#connection(hubId).open();
  }

  close(hubId: string): void {
    this.#connections.get(hubId)?.close();
  }

  /** Every connection closes: the window that read them is gone or reloading. */
  closeAll(): void {
    this.#o.updates?.dismissPairing();
    for (const c of this.#connections.values()) c.close();
  }

  /** Window closes keep notifications running. Quitting for an update must also close the streams. */
  stop(): void {
    this.closeAll();
    for (const stream of this.#streams.values()) stream.close();
  }

  /** Every waiting connection tries now, and live ones check they still are: the machine woke or the network changed. */
  retryAll(): void {
    for (const c of this.#connections.values()) c.retryNow();
    for (const [id, route] of this.#addresses) {
      route.recovery.changed();
      if (!route.target || route.target.addr !== this.#o.store.get(id)?.relay_addr) this.#streams.get(id)?.retryNow();
    }
  }

  /**
   * Whether the domain's hub has the push module on (`_cove/hello.modules`, which only the renderer reads): on
   * keeps its /notify, window or not, until the domain leaves; off drops it and the notifications it showed.
   */
  setPush(hubId: string, on: boolean, timing: PushTiming = PushTimingSchema.parse({})): void {
    if (!this.#o.store.get(hubId)) return;
    if (on) return this.#stream(hubId).open(timing);
    this.#streams.get(hubId)?.close();
    this.#o.notices.forget(hubId);
  }

  idle(sample: IdleSample): void {
    this.#idle = sample;
    for (const stream of this.#streams.values()) stream.idle(sample);
    // The main process still samples idle time after the window (and Chromium network events) goes away.
    const relayed = [...this.#addresses].filter(([id, r]) => r.target && r.target.addr === this.#o.store.get(id)?.relay_addr);
    if (!relayed.length || !this.#o.net.network) return;
    const next = this.#o.net.network();
    if (this.#network !== undefined && next !== this.#network) for (const [, route] of relayed) route.recovery.changed();
    this.#network = next;
  }

  send(hubId: string, link: number, bytes: Uint8Array): boolean {
    return this.#connections.get(hubId)?.send(link, bytes) ?? false;
  }

  /** The hub announced why it closes the connection `link` (HubBridge.closing). */
  closing(hubId: string, link: number, reason: string): void {
    this.#connections.get(hubId)?.closing(link, reason);
  }

  /** The renderer cannot use the connection `link` (HubBridge.drop). */
  drop(hubId: string, link: number): void {
    this.#connections.get(hubId)?.drop(link);
  }

  setAddrs(hubId: string, addrs: readonly string[], relayAddr?: string): void {
    const valid = addrs.filter((a) => parseAddr(a) !== null);
    if (!valid.length || (relayAddr && !valid.includes(relayAddr))) return;
    this.#o.store.setAddrs(hubId, valid, relayAddr);
    this.#watch(hubId);
  }

  #connection(hubId: string): Connection {
    const existing = this.#connections.get(hubId);
    if (existing) return existing;
    const { store, emit } = this.#o;
    const connection = new Connection({
      dial: this.#o.net,
      clock: this.#o.clock,
      random: this.#o.random,
      appVersion: this.#o.appVersion,
      ...this.#routes(hubId),
      discovered: (target, info) => this.#o.updates?.observe(target, info),
      state: (state) => {
        if (state.kind === "closed" || state.kind === "waiting" || state.kind === "signed_out") this.#o.updates?.forget(hubId);
        emit.state(hubId, state);
        if (state.kind === "closed" || state.kind === "connected") this.#streams.get(hubId)?.followRoute();
      },
      frame: (link, bytes) => emit.frame(hubId, link, bytes),
      // A refused credential cannot be repaired by reconnecting: the domain leaves this App, as “Leave” does
      // without the request, and pairing is the way back (design/modules.md §5).
      refused: () => {
        store.remove(hubId);
        this.#gone(hubId);
      },
    });
    this.#connections.set(hubId, connection);
    return connection;
  }

  #stream(hubId: string): NotifyStream {
    const existing = this.#streams.get(hubId);
    if (existing) return existing;
    const { store, notices } = this.#o;
    const stream = new NotifyStream({
      idle: () => this.#idle,
      dial: this.#o.net,
      clock: this.#o.clock,
      random: this.#o.random,
      ...this.#routes(hubId),
      sink: {
        sync: (items) => notices.sync(hubId, items),
        posted: (item) => notices.posted(hubId, item),
        withdrawn: (ids) => notices.withdrawn(hubId, ids),
      },
      // The module went off since the hello that opened the stream: what it showed goes, as with setPush(false).
      disabled: () => notices.forget(hubId),
      // The same dead credential the ABP connection would be told about: the domain leaves this App.
      refused: (reason) => {
        const connection = this.#connections.get(hubId);
        if (connection) return connection.signOut(reason);
        store.remove(hubId);
        this.#gone(hubId);
      },
    });
    this.#streams.set(hubId, stream);
    return stream;
  }

  #routes(hubId: string): RouteOptions {
    const { store } = this.#o;
    return {
      route: this.#address(hubId),
      target: () => {
        const domain = store.get(hubId);
        return domain && { ...store.routes(domain), credential: store.credential(hubId) };
      },
      remember: (target) => store.remember(hubId, target),
    };
  }

  showLocalNotice(notice: LocalSendNotice): void {
    if (!this.#o.store.get(notice.hub_id)) return;
    this.#o.notices.showLocal(notice);
  }

  withdrawLocalNotices(ids: readonly string[]): void {
    this.#o.notices.withdrawLocal(ids);
  }

  /** The domain left this App: its /notify stops and what it showed goes. */
  #gone(hubId: string): void {
    this.#o.updates?.forget(hubId);
    this.#streams.get(hubId)?.close();
    this.#streams.delete(hubId);
    this.#o.notices.forget(hubId);
  }
}
