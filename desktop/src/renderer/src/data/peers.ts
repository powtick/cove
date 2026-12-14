// Sessions a conversation names that the session list may not have (components §6 Create, mail;
// docs/architecture/agent-comms.md): what the session on screen created, read from the hub when it opens,
// and a letter's sender read by its id. An archived one opened from there is kept in the archive list, so
// it can open and the sidebar's current row follows it (components §1).

import type { CoveSession } from "@cove/backend/ops";
import { create } from "zustand";
import type { HubData, HubDataRuntime } from "./hub";
import { findSession, listCreated } from "./peers-ops";
import { scoped, unscoped } from "./view";

/** A creation row: the session made (scoped id) and when it was made. */
export interface Creation {
  readonly id: string;
  readonly at: string;
}

interface PeersState {
  /** What the hub listed as created by a session (scoped id), read when that session opened. */
  readonly created: Readonly<Record<string, readonly CoveSession[]>>;
  /** Sessions read by their id (scoped); `null` when the hub lists none. */
  readonly found: Readonly<Record<string, CoveSession | null>>;
  /** Archived sessions opened from a letter or a creation row, by hub: in the archive list while the window runs. */
  readonly kept: Readonly<Record<string, readonly CoveSession[]>>;
}

export const usePeers = create<PeersState>()(() => ({ created: {}, found: {}, kept: {} }));

/** Whether session `id`'s agent made `s`. */
export const madeBy = (s: CoveSession, id: string): boolean => s.created_by.kind === "agent" && s.created_by.session === id;

/** The creation rows of session `id`: the ones listed when it opened, and the ones the session list has pushed since. */
export function creationsOf(hub: HubData, hubId: string, id: string, listed: readonly CoveSession[] | undefined): Creation[] {
  const byId = new Map<string, CoveSession>();
  for (const s of listed ?? []) byId.set(s.summary.id, s);
  for (const s of Object.values(hub.domains[hubId]?.data.sessions ?? {})) if (madeBy(s, id)) byId.set(s.summary.id, s);
  return [...byId.values()].map((s) => ({ id: scoped(hubId, s.summary.id), at: s.summary.created_at })).sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
}

/** Reads what session `key`'s agent created. */
export async function loadCreated(runtime: HubDataRuntime, key: string): Promise<void> {
  const created = await listCreated(runtime, key);
  usePeers.setState((s) => ({ created: { ...s.created, [key]: created } }));
}

const asking = new Set<string>();

/** Reads one session by its id, once its domain is connected. An id already on its way, or already answered (none included), is not asked again. */
export async function lookUp(runtime: HubDataRuntime, key: string): Promise<void> {
  const parsed = unscoped(key);
  if (!parsed || !runtime.link(parsed.hub)?.ready || asking.has(key) || key in usePeers.getState().found) return;
  asking.add(key);
  try {
    const found = await findSession(runtime, key);
    usePeers.setState((s) => ({ found: { ...s.found, [key]: found ?? null } }));
  } finally {
    asking.delete(key);
  }
}

/** A session read here, by scoped id. */
export function peerOf(state: PeersState, key: string): CoveSession | undefined {
  const parsed = unscoped(key);
  if (!parsed) return undefined;
  const found = state.found[key];
  if (found) return found;
  for (const [creator, list] of Object.entries(state.created)) {
    if (unscoped(creator)?.hub !== parsed.hub) continue;
    const hit = list.find((s) => s.summary.id === parsed.id);
    if (hit) return hit;
  }
  return undefined;
}

/** Puts an archived session read here into the archive list. */
export function keep(key: string): void {
  const parsed = unscoped(key);
  const peer = peerOf(usePeers.getState(), key);
  if (!parsed || !peer?.archived_at) return;
  usePeers.setState((s) => ({ kept: { ...s.kept, [parsed.hub]: [...(s.kept[parsed.hub] ?? []).filter((x) => x.summary.id !== parsed.id), peer] } }));
}

/** The window let go of a domain: what was read of it goes too. */
export function clearDomainPeers(hubId: string): void {
  const mine = (key: string) => unscoped(key)?.hub === hubId;
  usePeers.setState((s) => ({
    created: Object.fromEntries(Object.entries(s.created).filter(([k]) => !mine(k))),
    found: Object.fromEntries(Object.entries(s.found).filter(([k]) => !mine(k))),
    kept: Object.fromEntries(Object.entries(s.kept).filter(([k]) => k !== hubId)),
  }));
}
