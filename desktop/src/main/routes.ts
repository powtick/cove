// Only connection setup and credential-free probes race. A caller may issue a write once it has a winner.
import { DirectRecovery, raceRoutes } from "@cove/backend/ops";
import { runDetached } from "../shared/detached";
import { systemClock } from "./clock";
import type { AuthInfo, HubTarget } from "./http";

export interface Routes {
  readonly hub_id: string;
  readonly relay_addr?: string | undefined;
  readonly addrs: readonly string[];
  readonly fingerprint: string;
  readonly preferred: string | undefined;
}

export interface Probe {
  health?(target: HubTarget): Promise<void>;
  info(target: HubTarget): Promise<AuthInfo>;
}

/**
 * The address one domain's hub is reached at. The connection that is open sets it, and until that one ends every
 * request of the domain goes there without trying another (docs/architecture/deployment.md, “Reachability”).
 */
export class HubRoute {
  #holder: object | undefined;
  #target: HubTarget | undefined;

  readonly recovery: DirectRecovery;
  constructor(
    clock = systemClock,
    private readonly refresh?: () => void,
    reconnect: () => void = () => undefined,
  ) {
    this.recovery = new DirectRecovery(clock, reconnect, runDetached);
  }
  get target(): HubTarget | undefined {
    return this.#target;
  }

  hold(holder: object, { addr, fingerprint }: HubTarget): void {
    this.#holder = holder;
    this.#target = { addr, fingerprint };
    this.refresh?.();
  }

  /** `holder` ended. The address stays when another connection has set it since. */
  release(holder: object): void {
    if (this.#holder !== holder) return;
    this.#holder = undefined;
    this.#target = undefined;
    this.recovery.stop();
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

/** Start all direct addresses first. Keep errors in dispatch order. */
export async function firstRoute<T extends { close(): void } | undefined>(
  domain: Routes,
  net: Probe,
  connect: (target: Candidate, info: AuthInfo) => Promise<T> | T,
  cancel?: AbortSignal,
  clock = systemClock,
): Promise<Result<T>> {
  if (cancel?.aborted) return { ok: false, errors: [] };
  const { addrs, preferred, fingerprint } = domain;
  const addresses = preferred && preferred !== domain.relay_addr && addrs.includes(preferred) ? [preferred, ...addrs] : addrs;
  try {
    const selected = await raceRoutes(
      addresses,
      domain.relay_addr,
      clock,
      async (addr, signal) => {
        const candidate = { addr, fingerprint, signal };
        const info = await net.info(candidate);
        signal.throwIfAborted();
        if (info.hub_id !== domain.hub_id) throw new RejectedHub("wrong_hub", info);
        return { target: { addr, fingerprint }, info, link: await connect(candidate, info) };
      },
      cancel,
    );
    return { ok: true, ...selected };
  } catch (error) {
    if (!(error instanceof AggregateError)) throw error;
    return { ok: false, errors: error.errors };
  }
}

type Opened<T> = { ok: true; target: HubTarget; link: T } | { ok: false; errors: readonly unknown[] };

/** Opens over the address in use, or over the first of all to answer when no connection has set one. */
export async function openRoute<T extends { close(): void }>(route: HubRoute, domain: Routes, net: Probe, connect: (target: Candidate) => Promise<T>, cancel: AbortSignal): Promise<Opened<T>> {
  const { target } = route;
  if (!target) return firstRoute(domain, net, connect, cancel, route.recovery.clock);
  try {
    return { ok: true, target, link: await connect({ ...target, signal: cancel }) };
  } catch (error) {
    return { ok: false, errors: [error] };
  }
}
