// Only connection setup and credential-free probes race. A caller may issue a write once it has a winner.
import { waitForLan } from "@cove/backend/ops";
import { systemClock } from "./clock";
import type { AuthInfo, HubTarget } from "./http";

export interface Routes {
  readonly hub_id: string;
  readonly clock?: typeof systemClock;
  readonly lan_first?: boolean | undefined;
  readonly addrs: readonly string[];
  readonly fingerprint: string;
  readonly preferred: string | undefined;
}

export interface Probe {
  info(target: HubTarget): Promise<AuthInfo>;
}

/**
 * The address one domain's hub is reached at. The connection that is open sets it, and until that one ends every
 * request of the domain goes there without trying another (docs/architecture/deployment.md, “Reachability”).
 */
export class HubRoute {
  #holder: object | undefined;
  #target: HubTarget | undefined;

  get target(): HubTarget | undefined {
    return this.#target;
  }

  heldBy(holder: object): boolean {
    return this.#holder === holder;
  }

  hold(holder: object, { addr, fingerprint }: HubTarget): void {
    this.#holder = holder;
    this.#target = { addr, fingerprint };
  }

  /** `holder` ended. The address stays when another connection has set it since. */
  release(holder: object): void {
    if (this.#holder !== holder) return;
    this.#holder = undefined;
    this.#target = undefined;
  }
}

export interface RouteOptions {
  readonly route: HubRoute;
  /** Read again for each attempt, including after the domain changed addresses or credentials. */
  readonly target: () => (Routes & { credential: string | undefined }) | undefined;
  readonly remember: (target: HubTarget) => void;
}

export class RejectedHub extends Error {
  constructor(
    readonly reason: "wrong_hub" | "client_outdated" | "hub_outdated" | "setup_not_done",
    readonly info: AuthInfo,
    readonly target?: HubTarget,
  ) {
    super(reason);
  }
}

type Candidate = HubTarget & { signal: AbortSignal };
type Result<T> = { ok: true; target: HubTarget; info: AuthInfo; link: T } | { ok: false; errors: readonly unknown[] };

/** Explicit routes start on LAN. Unmarked lists dispatch the last working address first. Keep errors in dispatch order. */
export async function firstRoute<T extends { close(): void } | undefined>(
  domain: Routes,
  net: Probe,
  connect: (target: Candidate, info: AuthInfo) => Promise<T> | T,
  cancel?: AbortSignal,
  clock = domain.clock ?? systemClock,
): Promise<Result<T>> {
  if (cancel?.aborted) return { ok: false, errors: [] };
  const { addrs, preferred, fingerprint } = domain;
  const addresses = new Set(!domain.lan_first && preferred && addrs.includes(preferred) ? [preferred, ...addrs] : addrs);
  const attempts = [...addresses].map((addr) => ({ addr, controller: new AbortController() }));
  const gate = domain.lan_first && attempts.length > 1 ? waitForLan((ms, run) => clock.after(ms, run)) : undefined;
  let winner: AbortSignal | undefined;
  const stop = () => {
    for (const { controller } of attempts) if (controller.signal !== winner) controller.abort();
    gate?.release();
  };
  cancel?.addEventListener("abort", stop, { once: true });
  try {
    const chosen = await Promise.any(
      attempts.map(async ({ addr, controller }, i) => {
        if (i && gate) {
          await gate.ready;
          controller.signal.throwIfAborted();
        }
        try {
          const { signal } = controller;
          const target = { addr, fingerprint, signal };
          const info = await net.info(target);
          signal.throwIfAborted();
          if (info.hub_id !== domain.hub_id) throw new RejectedHub("wrong_hub", info);
          const link = await connect(target, info);
          // An upgrade can finish just as another wins or the owner closes. Dispose even late successes.
          if (link) {
            if (signal.aborted) link.close();
            else signal.addEventListener("abort", () => link.close(), { once: true });
          }
          signal.throwIfAborted();
          return { signal, addr, info, link };
        } catch (error) {
          if (i === 0) gate?.release();
          throw error;
        }
      }),
    );
    winner = chosen.signal;
    return { ok: true, target: { addr: chosen.addr, fingerprint }, info: chosen.info, link: chosen.link };
  } catch (error) {
    if (!(error instanceof AggregateError)) throw error;
    return { ok: false, errors: error.errors };
  } finally {
    cancel?.removeEventListener("abort", stop);
    stop();
  }
}

type Opened<T> = { ok: true; target: HubTarget; link: T } | { ok: false; errors: readonly unknown[] };

/** Opens over the address in use, or over the first of all to answer when no connection has set one. */
export async function openRoute<T extends { close(): void }>(route: HubRoute, domain: Routes, net: Probe, connect: (target: Candidate) => Promise<T>, cancel: AbortSignal): Promise<Opened<T>> {
  const { target } = route;
  if (!target) return firstRoute(domain, net, connect, cancel);
  try {
    return { ok: true, target, link: await connect({ ...target, signal: cancel }) };
  } catch (error) {
    return { ok: false, errors: [error] };
  }
}
