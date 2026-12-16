// Only connection setup and credential-free probes race. A caller may issue a write once it has a winner.
import type { AuthInfo, HubTarget } from "./http";

export interface Routes {
  readonly hub_id: string;
  readonly addrs: readonly string[];
  readonly fingerprint: string;
  readonly preferred: string | undefined;
}

export interface Probe {
  info(target: HubTarget): Promise<AuthInfo>;
}

export interface RouteOptions {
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

/** Prefer the last working address at dispatch, never by waiting for it. Keep errors in dispatch order. */
export async function firstRoute<T extends { close(): void } | undefined>(
  domain: Routes,
  net: Probe,
  connect: (target: Candidate, info: AuthInfo) => Promise<T> | T,
  cancel?: AbortSignal,
): Promise<Result<T>> {
  if (cancel?.aborted) return { ok: false, errors: [] };
  const { addrs, preferred, fingerprint } = domain;
  const addresses = new Set(preferred && addrs.includes(preferred) ? [preferred, ...addrs] : addrs);
  const attempts = [...addresses].map((addr) => ({ addr, controller: new AbortController() }));
  let winner: AbortSignal | undefined;
  const stop = () => {
    for (const { controller } of attempts) if (controller.signal !== winner) controller.abort();
  };
  cancel?.addEventListener("abort", stop, { once: true });
  try {
    const chosen = await Promise.any(
      attempts.map(async ({ addr, controller }) => {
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
