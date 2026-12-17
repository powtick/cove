// Confirmed local send-failure notifications (design/components.md §13, states.md §1):
// When a prompt definitively fails on the sending client before bridge acceptance and the user is away from that
// session, post a deduplicated local system notification respecting the domain's error & sound preferences.
// Never notify for queued, retrying, cancelled, unconfirmed, or already-hub-accepted inputs, and never include prompt text.

import type { LocalSendNotice } from "../../../shared/bridge";

const UNCERTAIN_OR_IGNORED = new Set(["timed_out", "connection_lost", "bad_response", "result_unknown", "delivery_unknown", "delivery_unconfirmed", "not_connected", "cancelled"]);

const CONFIRMED_LOCAL_CODES = new Set([
  "delivery_timeout",
  "host_unreachable",
  "device_offline",
  "queue_full",
  "attachment_unavailable",
  "forbidden",
  "permission_denied",
  "read_only",
  "archived",
  "input_too_large",
  "command_interactive",
  "command_unknown",
  "not_writable",
  "agent_unavailable",
  "action_unavailable",
  "capability_missing",
]);

export function localSendNoticeId(hubId: string, inputId: string): string {
  return `local:send:${hubId}:${inputId}`;
}

/** True only when this client locally confirmed the message did not reach the hub/bridge. */
export function isConfirmedLocalSendFailure(outgoing: { readonly accepted?: boolean; readonly final?: boolean; readonly unsent?: string }): boolean {
  if (!outgoing.unsent || outgoing.accepted === true) return false;
  if (UNCERTAIN_OR_IGNORED.has(outgoing.unsent)) return false;
  return outgoing.final === true || CONFIRMED_LOCAL_CODES.has(outgoing.unsent);
}

export interface LocalNoticeHost {
  show(notice: LocalSendNotice): void;
  withdraw(ids: readonly string[]): void;
}

/** Tracks posted local send-failure notices per session so they deduplicate and withdraw cleanly. */
export class LocalSendNoticeTracker {
  readonly #bySession = new Map<string, Map<string, string>>();
  readonly #hubOfSession = new Map<string, string>();
  readonly #host: LocalNoticeHost;

  constructor(host: LocalNoticeHost) {
    this.#host = host;
  }

  /** Posts `notice` once per `(sessionKey, inputId)`; returns true when newly posted. */
  post(sessionKey: string, inputId: string, notice: LocalSendNotice): boolean {
    let map = this.#bySession.get(sessionKey);
    if (map?.has(inputId)) return false;
    if (!map) {
      map = new Map();
      this.#bySession.set(sessionKey, map);
    }
    this.#hubOfSession.set(sessionKey, notice.hub_id);
    map.set(inputId, notice.id);
    this.#host.show(notice);
    return true;
  }

  /** Withdraws the notice for one input (after resend, delete, or reconciliation). */
  withdrawInput(sessionKey: string, inputId: string): void {
    const map = this.#bySession.get(sessionKey);
    const id = map?.get(inputId);
    if (!map || !id) return;
    map.delete(inputId);
    if (map.size === 0) {
      this.#bySession.delete(sessionKey);
      this.#hubOfSession.delete(sessionKey);
    }
    this.#host.withdraw([id]);
  }

  /** Withdraws all local send-failure notices for a session (when the user opens/focuses it). */
  withdrawSession(sessionKey: string): void {
    const map = this.#bySession.get(sessionKey);
    if (!map || map.size === 0) return;
    const ids = [...map.values()];
    this.#bySession.delete(sessionKey);
    this.#hubOfSession.delete(sessionKey);
    this.#host.withdraw(ids);
  }

  /** Withdraws all local send-failure notices belonging to a domain (when leaving it). */
  withdrawDomain(hubId: string): void {
    const ids: string[] = [];
    for (const [sessionKey, map] of [...this.#bySession]) {
      if (this.#hubOfSession.get(sessionKey) !== hubId) continue;
      ids.push(...map.values());
      this.#bySession.delete(sessionKey);
      this.#hubOfSession.delete(sessionKey);
    }
    if (ids.length > 0) this.#host.withdraw(ids);
  }
}
