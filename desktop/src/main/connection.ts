// One domain's connection to its hub (docs/architecture/boundary.md): GET /auth/info, then GET /abp upgraded
// to a WebSocket, following the hub's route policy; ABP bytes go both ways untouched. Lost connections come back with
// backoff, dead ones are found by ping. Time and the network come in from outside, so tests drive both.

import { COVE_API_VERSION, LAN_RECHECK_MS } from "@cove/backend/ops";
import { compareVersions } from "@cove/backend/release";
import type { LinkError, LinkState } from "../shared/bridge";
import { runDetached } from "../shared/detached";
import { type AuthInfo, HubHttpError, HubResponseError, type HubTarget } from "./http";
import { PinError } from "./pin";
import { firstRoute, type Probe, RejectedHub, type RouteOptions } from "./routes";
import type { WsHandlers } from "./ws";

/** An open WebSocket to a hub. `start` begins delivering what the hub sends. */
export interface Link {
  start(): void;
  send(bytes: Uint8Array): boolean;
  ping(): void;
  close(code?: number): void;
}

/** The network as a connection uses it; http.ts in the app, a stand-in in tests. */
export interface Dial extends Probe {
  health?(target: HubTarget): Promise<void>;
  open(target: HubTarget, credential: string, handlers: WsHandlers): Promise<Link>;
}

export interface Clock {
  now(): number;
  /** Runs `fn` after `ms`; the result cancels it. */
  after(ms: number, fn: () => void): () => void;
}

export interface ConnectionOptions extends RouteOptions {
  readonly dial: Dial;
  readonly clock: Clock;
  /** In [0, 1), for the jitter. */
  readonly random: () => number;
  readonly appVersion: string;
  readonly moved?: () => void;
  readonly discovered?: (target: HubTarget, info: AuthInfo) => void;
  readonly state: (state: LinkState) => void;
  readonly frame: (link: number, bytes: Uint8Array) => void;
  /** The hub refused the credential (401 and its error name): it is dead, forget it. */
  readonly refused: (reason: string) => void;
}

const RETRY_MIN_MS = 1_000;
const RETRY_MAX_MS = 30_000;
/** A link that stayed up this long reconnects at once when it drops, and starts the backoff over. */
export const STABLE_MS = 30_000;
/** Ping this often; a link that answers nothing for two of these is dead (the machine slept, a NAT forgot it). */
export const PING_MS = 20_000;
/** After waking or a change of network a live link answers within this; every request waits on its address. */
export const PROBE_MS = 5_000;

/** How long to wait before try `attempt` (0-based): doubling from 1 s to 30 s, the upper half at random. */
export function retryDelay(attempt: number, random: () => number): number {
  const ceiling = Math.min(RETRY_MAX_MS, RETRY_MIN_MS * 2 ** Math.min(attempt, 16));
  return Math.round(ceiling / 2 + (random() * ceiling) / 2);
}

/** The same numeric and pre-release ordering used by the hub and the desktop updater. */
export function olderThan(version: string, min: string): boolean {
  return compareVersions(version, min) < 0;
}

/**
 * Whether this App and the hub `info` describes can talk: `client_outdated` when the hub takes desktop
 * clients only from a later version (or speaks only later `_cove` versions), `hub_outdated` when it speaks
 * only earlier ones (design/modules.md §5 “App update required”“Hub update required”).
 */
export function compatibility(info: AuthInfo, appVersion: string): "ok" | "client_outdated" | "hub_outdated" {
  if (olderThan(appVersion, info.min_client.desktop)) return "client_outdated";
  const { min, max } = info.api;
  if (COVE_API_VERSION < min) return "client_outdated";
  return COVE_API_VERSION > max ? "hub_outdated" : "ok";
}

/** Closing reasons (`_cove/connection/closing`) after which the credential is dead: unpair, do not reconnect. */
const SIGN_OUT_REASONS: ReadonlySet<string> = new Set(["credential_revoked"]);

export function checkVersion(info: AuthInfo, appVersion: string, target: HubTarget): void {
  const fit = compatibility(info, appVersion);
  if (fit !== "ok") throw new RejectedHub(fit, info, { addr: target.addr, fingerprint: target.fingerprint });
}

/** Which failure to report when every address failed: the most telling one. */
const RANK: Record<LinkError, number> = { unreachable: 0, refused: 1, wrong_hub: 2, pin_mismatch: 3 };

function linkError(error: unknown): LinkError {
  if (error instanceof PinError) return "pin_mismatch";
  if (error instanceof RejectedHub) return "wrong_hub";
  if (error instanceof HubHttpError || error instanceof HubResponseError) return "refused";
  return "unreachable";
}

export class Connection {
  readonly #o: ConnectionOptions;
  #state: LinkState = { kind: "closed" };
  #wanted = false;
  #dial: AbortController | undefined;
  /** Failed tries in a row. */
  #attempt = 0;
  #sequence = 0;
  #linkId = 0;
  #lanTimer: (() => void) | undefined;
  #checking: AbortController | undefined;
  #candidate: { id: number; link: Link; target: HubTarget; info: AuthInfo } | undefined;
  #link: Link | undefined;
  #connectedAt = 0;
  #lastSeen = 0;
  /** The pending retry or ping. */
  #timer: (() => void) | undefined;

  constructor(options: ConnectionOptions) {
    this.#o = options;
  }

  get state(): LinkState {
    return this.#state;
  }

  open(): void {
    if (this.#wanted) return;
    this.#wanted = true;
    this.#attempt = 0;
    this.#start();
  }

  close(): void {
    this.#wanted = false;
    this.#dial?.abort();
    this.#dial = undefined;
    this.#stopTimer();
    const link = this.#link;
    this.#link = undefined;
    link?.close(1000);
    this.#set({ kind: "closed" });
  }

  /** Try now rather than wait: the machine woke, the network came back, or someone asked. */
  retryNow(): void {
    if (!this.#wanted) return;
    const kind = this.#state.kind;
    if (kind === "connected") {
      this.#probe();
      this.#checkLan();
    } else if (kind !== "connecting") {
      this.#stopTimer();
      this.#start();
    }
  }

  /**
   * The hub said why it closes `link`. A reason that kills the credential signs out at once, before the close
   * reaches the backoff, and wins over the 401 a racing reconnect may already have reported.
   */
  closing(link: number, reason: string): void {
    if (link !== this.#linkId || !SIGN_OUT_REASONS.has(reason)) return;
    this.signOut(reason);
  }

  /** The credential is dead (the hub said so here or on the domain's /notify): stop, and leave the domain. */
  signOut(reason: string): void {
    this.#dial?.abort();
    this.#dial = undefined;
    this.#stopTimer();
    const open = this.#link;
    this.#link = undefined;
    open?.close(1000);
    this.#o.refused(reason);
    this.#set({ kind: "signed_out", reason });
  }

  /**
   * The renderer cannot use the connection `link` (its byte stream broke, or its handshake failed): close it
   * and connect again as after any drop, after the backoff unless it had been up long enough.
   */
  drop(link: number): void {
    if (link === this.#candidate?.id) return this.routesChanged();
    const open = this.#link;
    if (link !== this.#linkId || !open) return;
    this.#dropped(link);
    open.close(1000);
  }

  /** Sends on the connection `link`; false when that one is gone. */
  send(link: number, bytes: Uint8Array): boolean {
    // Only the renderer knows when its last request has settled. Its initialize on the offered link accepts it.
    if (link === this.#candidate?.id) {
      const next = this.#candidate;
      this.#candidate = undefined;
      const old = this.#link;
      this.#stopTimer();
      this.#adopt(next.id, next);
      old?.close(1000);
      this.#o.moved?.();
    }
    if (link !== this.#linkId || !this.#link) return false;
    return this.#link.send(bytes);
  }

  #set(state: LinkState): void {
    if (state.kind !== "connected") {
      this.#o.route.release(this);
      this.#stopLan();
    }
    this.#state = state;
    this.#o.state(state);
  }

  #stopTimer(): void {
    this.#timer?.();
    this.#timer = undefined;
  }

  #start(): void {
    const dial = new AbortController();
    this.#dial = dial;
    this.#set({ kind: "connecting" });
    runDetached("hub_connect", this.#run(dial.signal));
  }

  async #run(cancel: AbortSignal): Promise<void> {
    const target = this.#o.target();
    if (!target) return this.close();
    const { credential } = target;
    if (!credential) return this.#set({ kind: "signed_out", reason: "no_credential" });
    const linkId = ++this.#sequence;
    const result = await firstRoute(
      target,
      this.#o.dial,
      (candidate, info) => {
        checkVersion(info, this.#o.appVersion, candidate);
        return this.#o.dial.open(candidate, credential, this.#handlers(linkId, candidate.signal));
      },
      cancel,
      this.#o.clock,
    );
    if (cancel.aborted) {
      if (result.ok) result.link.close(1000);
      return;
    }
    this.#dial = undefined;
    if (!result.ok) return this.#failed(result.errors);
    this.#adopt(linkId, result);
  }

  #adopt(linkId: number, result: { target: HubTarget; info: AuthInfo; link: Link }): void {
    this.#o.discovered?.(result.target, result.info);
    this.#o.remember(result.target);
    this.#o.route.hold(this, result.target);
    this.#connected(linkId, result.link, result.target.addr);
  }

  #failed(errors: readonly unknown[]): void {
    let reason: LinkError = "unreachable";
    for (const error of errors) {
      if (error instanceof HubHttpError && error.status === 401) return this.signOut(error.error ?? "invalid_credentials");
      if (error instanceof RejectedHub) {
        if (error.target) this.#o.discovered?.(error.target, error.info);
        if (error.reason === "client_outdated") return this.#set({ kind: "outdated", min_version: error.info.min_client.desktop });
        if (error.reason === "hub_outdated") return this.#retryLater((retryAt) => ({ kind: "hub_outdated", hub_version: error.info.hub_version, retry_at: retryAt }));
      }
      const failure = linkError(error);
      if (RANK[failure] > RANK[reason]) reason = failure;
    }
    this.#retryLater((retryAt) => ({ kind: "waiting", retry_at: retryAt, error: reason }));
  }

  #connected(linkId: number, link: Link, addr: string): void {
    this.#linkId = linkId;
    this.#link = link;
    this.#connectedAt = this.#o.clock.now();
    this.#lastSeen = this.#connectedAt;
    this.#set({ kind: "connected", link: linkId, addr });
    link.start();
    if (this.#link === link) {
      this.#armPing();
      this.routesChanged();
    }
  }

  routesChanged(): void {
    this.#stopLan();
    const target = this.#o.target();
    if (this.#state.kind !== "connected" || !target?.lan_first || this.#state.addr === target.addrs[0] || !this.#o.dial.health) return;
    this.#lanTimer = this.#o.clock.after(LAN_RECHECK_MS, () => {
      this.#lanTimer = undefined;
      this.#checkLan();
    });
  }

  #stopLan(): void {
    this.#lanTimer?.();
    this.#lanTimer = undefined;
    this.#checking?.abort();
    this.#checking = undefined;
    this.#discard();
  }

  #discard(): void {
    const pending = this.#candidate;
    this.#candidate = undefined;
    pending?.link.close(1000);
  }

  #checkLan(): void {
    const target = this.#o.target();
    const addr = target?.lan_first && target.addrs[0];
    const state = this.#state;
    if (!addr || !target.credential || !this.#o.dial.health || state.kind !== "connected" || addr === state.addr || this.#checking || this.#candidate) return;
    this.#lanTimer?.();
    this.#lanTimer = undefined;
    const check = new AbortController();
    this.#checking = check;
    const { signal } = check;
    const { credential, fingerprint } = target;
    runDetached(
      "lan_probe",
      this.#o.dial
        .health({ addr, fingerprint, signal })
        .then(async () => {
          if (signal.aborted) return;
          const id = ++this.#sequence;
          const result = await firstRoute(
            { ...target, addrs: [addr] },
            this.#o.dial,
            (candidate, info) => {
              checkVersion(info, this.#o.appVersion, candidate);
              return this.#o.dial.open(candidate, credential, this.#handlers(id, candidate.signal));
            },
            signal,
          );
          if (!result.ok) return;
          if (signal.aborted || this.#state !== state) return result.link.close(1000);
          this.#candidate = { id, ...result };
          this.#o.state({ ...state, lanCandidate: id });
        })
        .catch(() => {
          // A failed probe leaves the live relay alone.
        })
        .finally(() => {
          if (this.#checking !== check) return;
          this.#checking = undefined;
          if (!this.#candidate) this.routesChanged();
        }),
    );
  }

  #handlers(linkId: number, signal: AbortSignal): WsHandlers {
    return {
      message: (bytes) => {
        if (!signal.aborted && linkId === this.#linkId && this.#link) this.#o.frame(linkId, bytes);
      },
      activity: () => {
        if (!signal.aborted && linkId === this.#linkId) this.#lastSeen = this.#o.clock.now();
      },
      closed: () => {
        if (!signal.aborted) this.#dropped(linkId);
      },
    };
  }

  #dropped(linkId: number): void {
    if (this.#candidate?.id === linkId) return this.routesChanged();
    if (linkId !== this.#linkId || !this.#link) return;
    this.#link = undefined;
    this.#stopTimer();
    if (!this.#wanted) return;
    if (this.#o.clock.now() - this.#connectedAt >= STABLE_MS) {
      this.#attempt = 0;
      this.#start();
    } else this.#retryLater((retryAt) => ({ kind: "waiting", retry_at: retryAt, error: "unreachable" }));
  }

  /** Tries again after the backoff; meanwhile the state is what `state` makes of the time of that try. */
  #retryLater(state: (retryAt: number) => LinkState): void {
    const delay = retryDelay(this.#attempt++, this.#o.random);
    this.#set(state(this.#o.clock.now() + delay));
    this.#timer = this.#o.clock.after(delay, () => {
      this.#timer = undefined;
      this.#start();
    });
  }

  #probe(): void {
    const link = this.#link;
    if (!link) return;
    this.#stopTimer();
    const asked = this.#o.clock.now();
    this.#timer = this.#o.clock.after(PROBE_MS, () => {
      this.#timer = undefined;
      if (this.#lastSeen < asked) return link.close(1001);
      this.#armPing();
    });
    link.ping();
  }

  #armPing(): void {
    this.#timer = this.#o.clock.after(PING_MS, () => {
      this.#timer = undefined;
      const link = this.#link;
      if (!link) return;
      if (this.#o.clock.now() - this.#lastSeen >= 2 * PING_MS) return link.close(1001);
      link.ping();
      this.#armPing();
    });
  }
}
