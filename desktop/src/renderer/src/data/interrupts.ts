// Interrupting a session's running turn (flows §4, fixtures/events.md E5): one `session/interrupt` per
// turn, naming it. From the press until that turn is over the page says “Interrupting” and the stop button is
// grey; pressing again (or ⌘.) sends nothing. A request the hub refused can be made again. The turn stays
// noted after it ended, so an ending the agent could not confirm reads “Couldn't confirm the interrupt” here (E5 2b).

import type { Session } from "@agent-bridge/protocol";
import { create } from "zustand";
import { restoreInputs } from "../detail/drafts";
import type { HubDataRuntime } from "./hub";
import { CoveError } from "./link";
import { interruptSession } from "./session-actions";
import { unscoped } from "./view";

/** The turn being interrupted, by session key. */
const useInterrupts = create<{ bySession: Readonly<Record<string, string>> }>()(() => ({ bySession: {} }));

const set = (key: string, turn: string | undefined) =>
  useInterrupts.setState((s) => {
    const { [key]: _was, ...rest } = s.bySession;
    return { bySession: turn === undefined ? rest : { ...rest, [key]: turn } };
  });

/** The domain is gone (left or unpaired): what was interrupted there is forgotten. */
export function clearDomainInterrupts(hubId: string): void {
  useInterrupts.setState((s) => ({ bySession: Object.fromEntries(Object.entries(s.bySession).filter(([key]) => unscoped(key)?.hub !== hubId)) }));
}

/** Whether `turn` of the session is, or was last, interrupted from here. */
export function interrupting(key: string, turn: string | undefined): boolean {
  return turn !== undefined && useInterrupts.getState().bySession[key] === turn;
}

export function useInterrupting(key: string, turn: string | undefined): boolean {
  return useInterrupts((s) => turn !== undefined && s.bySession[key] === turn);
}

/**
 * Interrupts `turn` unless it already is: false when nothing was sent, or the turn was over before the
 * request got there (`not_working`: nothing to say, E5 3). Throws what the hub said when it refused.
 */
export async function interruptOnce(runtime: HubDataRuntime, key: string, turn: string): Promise<boolean> {
  if (interrupting(key, turn)) return false;
  set(key, turn);
  try {
    const returned = await interruptSession(runtime, key, { turn });
    if (returned) restoreInputs(key, returned);
    return true;
  } catch (error) {
    set(key, undefined);
    if (error instanceof CoveError && error.name === "not_working") return false;
    throw error;
  }
}

/** The turn an interrupt names: the one running, also while it waits on a card (ABP input.md); none otherwise. */
export function interruptTurnOf(session: Session | undefined): string | undefined {
  const state = session?.state;
  return state?.activity === "working" || state?.activity === "waiting" ? state.turn : undefined;
}

/**
 * Interrupts the session's running turn, by name. Without one to name nothing is sent: an interrupt with
 * no turn would stop whatever runs when it arrives, the next turn too (E5 3).
 */
export function interruptRunning(runtime: HubDataRuntime, key: string, session: Session | undefined): Promise<boolean> {
  const turn = interruptTurnOf(session);
  return turn === undefined ? Promise.resolve(false) : interruptOnce(runtime, key, turn);
}
