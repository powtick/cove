import { Activity, type IdleSample, type PushTiming } from "../shared/presence";
// One domain's GET /notify (api.md §4.4, §5.1): the main process keeps it while the domain's hub has the push
// module on, window or no window, so system notifications come and go with the hub's. Every connection starts
// with a `sync` snapshot, so a lost one simply connects again (following the domain's route policy with backoff); nothing is
// resumed. Time and the network come in from outside, so tests drive both.

import { LAN_RECHECK_MS, NOTIFICATIONS, NOTIFY_EVENTS, type Posted } from "@cove/backend/ops";
import { reportDetached, runDetached } from "../shared/detached";
import { type Clock, retryDelay, STABLE_MS } from "./connection";
import { HubHttpError, type HubTarget, type NotifyLink } from "./http";
import { openRoute, type Probe, type RouteOptions } from "./routes";
import { SseError, SseReader } from "./sse";

/** The network as the stream uses it; http.ts in the app, a stand-in in tests. */
export interface NotifyDial extends Probe {
  health?(target: HubTarget): Promise<void>;
  presence(target: HubTarget, credential: string, active: boolean): Promise<void>;
  notify(target: HubTarget, credential: string): Promise<NotifyLink>;
}

/** Where one domain's notifications go (notices.ts). */
export interface NotifySink {
  sync(items: readonly Posted[]): void;
  posted(item: Posted): void;
  withdrawn(ids: readonly string[]): void;
}

export interface NotifyStreamOptions extends RouteOptions {
  readonly idle: () => IdleSample;
  readonly dial: NotifyDial;
  readonly clock: Clock;
  /** In [0, 1), for the jitter. */
  readonly random: () => number;
  readonly sink: NotifySink;
  /** The hub refused the credential (401, or `credential_revoked` before closing): the domain leaves this App. */
  readonly refused: (reason: string) => void;
  /** The hub turned the stream down for good (push module off, not a desktop): it stops until opened again. */
  readonly disabled: () => void;
}

/** Refusals that trying again cannot change until the hub's modules do (api.md §5.1). */
const STOPS: ReadonlySet<string> = new Set(["module_disabled", "forbidden"]);

/** Parses `data` as JSON against `schema`; undefined when it is not that. */
function parse<T>(schema: { safeParse(v: unknown): { success: true; data: T } | { success: false } }, data: string): T | undefined {
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch {
    return undefined;
  }
  const parsed = schema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

export class NotifyStream {
  readonly #o: NotifyStreamOptions;
  #timing: PushTiming | undefined;
  #activity: Activity | undefined;
  #watchdog: (() => void) | undefined;
  /** Bumped by every new try, by close and by the end of a link; a callback that finds it changed stops. */
  #try = 0;
  /** Failed tries in a row. */
  #attempt = 0;
  #link: NotifyLink | undefined;
  #address: HubTarget | undefined;
  #lanTimer: (() => void) | undefined;
  #dial: AbortController | undefined;
  /** When the current link opened; 0 before it has. */
  #connectedAt = 0;
  /** What the hub said before closing the current link (`_cove/connection/closing`). */
  #closing: string | undefined;
  #timer: (() => void) | undefined;

  constructor(options: NotifyStreamOptions) {
    this.#o = options;
  }

  idle(sample: IdleSample): void {
    this.#activity?.sample(sample);
  }

  open(timing: PushTiming): void {
    const old = this.#timing;
    if (old?.notify_heartbeat_ms === timing.notify_heartbeat_ms && old.presence_report_interval_ms === timing.presence_report_interval_ms && old.push_escalate_ms === timing.push_escalate_ms) return;
    this.#end();
    this.#timing = timing;
    this.#attempt = 0;
    this.#start();
  }

  close(): void {
    this.#timing = undefined;
    this.#end();
  }

  /** Connects again now: the machine woke or the network changed, and an open stream may be dead without a word. */
  retryNow(): void {
    if (!this.#timing) return;
    this.#end();
    this.#attempt = 0;
    this.#start();
  }

  /** Follow the window's socket. While the window is closed, only the background stream can check for LAN recovery. */
  followRoute(): void {
    this.#lanTimer?.();
    this.#lanTimer = undefined;
    const target = this.#o.target();
    const { route, dial } = this.#o;
    const current = this.#address;
    if (!current) return;
    if (route.target && current.addr !== route.target.addr) return this.retryNow();
    if (!target?.lan_first || !dial.health) return;
    if (!route.target) route.hold(this, current);
    const addr = target.addrs[0];
    if (!route.heldBy(this) || !addr || addr === current.addr) return;
    const check = dial.health.bind(dial);
    const valid = () => this.#address === current && route.heldBy(this) && this.#o.target()?.addrs[0] === addr && this.#o.target()?.lan_first;
    this.#lanTimer = this.#o.clock.after(LAN_RECHECK_MS, () => {
      if (!valid()) return;
      runDetached(
        "notify_lan",
        check({ addr, fingerprint: target.fingerprint }).then(
          () => {
            if (valid()) this.retryNow();
          },
          () => {
            if (valid()) this.followRoute();
          },
        ),
      );
    });
  }

  /** Drops the link and whatever was going to happen next. */
  #end(): void {
    this.#try++;
    this.#address = undefined;
    this.#lanTimer?.();
    this.#lanTimer = undefined;
    this.#watchdog?.();
    this.#watchdog = undefined;
    this.#activity?.stop();
    this.#activity = undefined;
    this.#dial?.abort();
    this.#dial = undefined;
    this.#timer?.();
    this.#timer = undefined;
    this.#o.route.release(this);
    const link = this.#link;
    this.#link = undefined;
    link?.close();
  }

  #start(): void {
    const tryId = ++this.#try;
    this.#connectedAt = 0;
    this.#closing = undefined;
    runDetached("notify_connect", this.#run(tryId));
  }

  #failed(errors: readonly unknown[]): void {
    for (const error of errors) {
      if (!(error instanceof HubHttpError)) continue;
      if (error.status === 401) return this.#signOut(error.error ?? "invalid_credentials");
      if (STOPS.has(error.error ?? "")) {
        this.close();
        return this.#o.disabled();
      }
    }
    return this.#retryLater();
  }

  async #run(tryId: number): Promise<void> {
    const target = this.#o.target();
    if (!target?.credential) return this.close();
    const { credential } = target;
    const dial = new AbortController();
    this.#dial = dial;
    const { route } = this.#o;
    const result = await openRoute(route, target, this.#o.dial, (candidate) => this.#o.dial.notify(candidate, credential), dial.signal);
    if (tryId !== this.#try) {
      if (result.ok) result.link.close();
      return;
    }
    this.#dial = undefined;
    if (!result.ok) return this.#failed(result.errors);
    if (route.target && route.target.addr !== result.target.addr) {
      result.link.close();
      return this.retryNow();
    }
    this.#link = result.link;
    this.#address = result.target;
    this.#o.remember(result.target);
    // The window's connection decides while there is one; without it the domain's requests go where this stream is.
    if (!route.target) route.hold(this, result.target);
    this.followRoute();
    this.#connectedAt = this.#o.clock.now();
    const reader = new SseReader();
    const timing = this.#timing;
    if (!timing) return this.#end();
    const touch = () => {
      this.#watchdog?.();
      this.#watchdog = this.#o.clock.after(2 * timing.notify_heartbeat_ms, () => this.#broken(tryId));
    };
    touch();
    // Serialize changes so an earlier POST cannot arrive after a newer one.
    let pending: boolean | undefined;
    let sending = false;
    const flush = async () => {
      sending = true;
      try {
        while (pending !== undefined && tryId === this.#try) {
          const active = pending;
          pending = undefined;
          await this.#o.dial.presence(result.target, credential, active);
        }
      } catch {
        this.#broken(tryId);
      } finally {
        sending = false;
      }
    };
    const synced = () => {
      if (this.#activity) return;
      this.#activity = new Activity(this.#o.clock, timing, (active) => {
        pending = active;
        if (!sending) runDetached("notify_presence", flush());
      });
      this.#activity.sample(this.#o.idle());
    };
    result.link.start({
      chunk: (bytes) => {
        if (tryId !== this.#try || !bytes.length) return;
        touch();
        this.#chunk(tryId, reader, bytes, synced);
      },
      closed: () => this.#closed(tryId),
    });
  }

  /**
   * The body as it arrives, from the socket's data event. A stream that is not SSE is broken; so is one whose
   * notification could not be kept or shown (the disk, Notification Center): reported, and the link starts over
   * from a fresh `sync`, instead of the failure escaping into the main process.
   */
  #chunk(tryId: number, reader: SseReader, bytes: Uint8Array, synced: () => void): void {
    if (tryId !== this.#try) return;
    try {
      for (const e of reader.push(bytes)) {
        if (tryId !== this.#try) return;
        this.#event(tryId, e.event, e.data, synced);
      }
    } catch (error) {
      if (!(error instanceof SseError)) reportDetached("notify_event", error);
      this.#broken(tryId);
    }
  }

  #event(tryId: number, event: string, data: string, synced: () => void): void {
    const { sink } = this.#o;
    switch (event) {
      case "sync": {
        const sync = parse(NOTIFY_EVENTS.sync, data);
        if (!sync) return this.#broken(tryId);
        sink.sync(sync.items);
        return synced();
      }
      case "posted": {
        const item = parse(NOTIFY_EVENTS.posted, data);
        return item ? sink.posted(item) : this.#broken(tryId);
      }
      case "withdrawn": {
        const withdrawn = parse(NOTIFY_EVENTS.withdrawn, data);
        return withdrawn ? sink.withdrawn(withdrawn.ids) : this.#broken(tryId);
      }
      case "_cove/connection/closing": {
        const reason = parse(NOTIFICATIONS["connection/closing"].params, data)?.reason;
        if (reason === "credential_revoked") return this.#signOut(reason);
        this.#closing = reason;
        return;
      }
    }
  }

  /** What came is not the contract's: this link is no use, so connect again as after a drop. */
  #broken(tryId: number): void {
    if (tryId !== this.#try) return;
    this.#closed(tryId);
  }

  #closed(tryId: number): void {
    if (tryId !== this.#try) return;
    this.#end();
    if (!this.#timing) return;
    const stable = this.#connectedAt > 0 && this.#o.clock.now() - this.#connectedAt >= STABLE_MS;
    if (stable) this.#attempt = 0;
    // A hub that is restarting is not back at once: wait as after any failure (api.md §4.3).
    if (stable && this.#closing !== "hub_restarting") this.#start();
    else this.#retryLater();
  }

  #signOut(reason: string): void {
    this.close();
    this.#o.refused(reason);
  }

  #retryLater(): void {
    const delay = retryDelay(this.#attempt++, this.#o.random);
    this.#timer = this.#o.clock.after(delay, () => {
      this.#timer = undefined;
      this.#start();
    });
  }
}
