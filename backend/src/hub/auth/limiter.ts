// Rate limits for one-time codes (pairing, node join), counted per source address in memory. Pure: the caller
// passes the time. After the free failures within the window, each attempt waits, doubling up to the longest.

import { CODE_BACKOFF_BASE_MS, CODE_BACKOFF_MAX_MS, CODE_FAILURE_WINDOW_MS, CODE_FREE_FAILURES_PER_ADDRESS } from "../../shared/constants.js";

interface Entry {
  failures: number;
  last_failure_ms: number;
  blocked_until_ms: number;
}

export type Verdict = { readonly ok: true } | { readonly ok: false; readonly retry_after_s: number };

export class AddressLimiter {
  readonly #entries = new Map<string, Entry>();

  /** Whether an attempt from this address may go ahead now; a refused attempt is not counted. */
  check(address: string, nowMs: number): Verdict {
    const until = this.#blockedUntil(address, nowMs);
    return until > nowMs ? { ok: false, retry_after_s: Math.ceil((until - nowMs) / 1000) } : { ok: true };
  }

  /** Counts a failed attempt against the address. */
  fail(address: string, nowMs: number): void {
    const old = this.#entries.get(address);
    const entry = old === undefined || this.#expired(old, nowMs) ? { failures: 0, last_failure_ms: nowMs, blocked_until_ms: 0 } : old;
    entry.failures += 1;
    entry.last_failure_ms = nowMs;
    const over = entry.failures - CODE_FREE_FAILURES_PER_ADDRESS;
    if (over > 0) entry.blocked_until_ms = nowMs + Math.min(CODE_BACKOFF_BASE_MS * 2 ** (over - 1), CODE_BACKOFF_MAX_MS);
    this.#entries.set(address, entry);
  }

  /** A success clears the address's failures. */
  succeed(address: string): void {
    this.#entries.delete(address);
  }

  /** Forgets entries that have expired; call now and then to keep memory small. */
  prune(nowMs: number): void {
    for (const [address, entry] of this.#entries) if (this.#expired(entry, nowMs)) this.#entries.delete(address);
  }

  get size(): number {
    return this.#entries.size;
  }

  /** A whole window has passed since the last failure and since the wait ended, so waiting out the longest wait does not reset the count. */
  #expired(entry: Entry, nowMs: number): boolean {
    return nowMs >= Math.max(entry.last_failure_ms, entry.blocked_until_ms) + CODE_FAILURE_WINDOW_MS;
  }

  #blockedUntil(address: string, nowMs: number): number {
    const entry = this.#entries.get(address);
    return entry === undefined || this.#expired(entry, nowMs) ? 0 : entry.blocked_until_ms;
  }
}
