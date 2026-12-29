// The window reports the sessions on screen, each only to its own domain. Each link gets fresh state.
import { PRESENCE_SESSIONS_MAX, PUSH_ESCALATE_MS } from "@cove/backend/ops";
import { create } from "zustand";
import { runDetached } from "../../../shared/detached";
import { Activity, type IdleSample, PushTimingSchema } from "../../../shared/presence";
import { currentPane, isShown, panesOf } from "../panes";
import { call } from "./cove";
import type { HubData, HubDataRuntime } from "./hub";
import { unscoped } from "./view";

interface PresenceState {
  readonly focused: boolean;
  readonly idle_ms: number;
}

export const usePresence = create<PresenceState>()(() => ({ focused: false, idle_ms: 0 }));

type View = Parameters<typeof panesOf>[0];

/** The sessions the window reports to their hubs, while it has the focus: the one the keyboard works on first. */
export function watchedSessions(s: View, p: PresenceState): readonly string[] {
  if (!p.focused) return [];
  const first = currentPane(s)?.id;
  const ids = panesOf(s).map((pane) => pane.id);
  return [...ids.filter((id) => id === first), ...ids.filter((id) => id !== first)];
}

/** Hubs that ask where the person is: for notifications, for the inbox, or both. */
const asks = (modules: readonly string[] | undefined): boolean => modules !== undefined && (modules.includes("push") || modules.includes("inbox"));

/** Whether the person is looking at session `id`: it is on screen, the window has the focus and they are not away. */
export function lookingAt(s: View, p: PresenceState, id: string, hub?: HubData): boolean {
  if (!p.focused || !isShown(s, id)) return false;
  const key = unscoped(id);
  const threshold = key && hub?.domains[key.hub]?.hello?.constants.push_escalate_ms;
  return p.idle_ms < (threshold || PUSH_ESCALATE_MS);
}

export interface PresenceReporterOptions {
  readonly runtime: Pick<HubDataRuntime, "store" | "link">;
  readonly clock: { now(): number; after(ms: number, fn: () => void): () => void };
}

export class PresenceReporter {
  #sample: IdleSample = { idle_ms: 0, input: false };
  #sessions: readonly string[] = [];
  readonly #links = new Map<string, { link: number; activity: Activity; view: () => void }>();

  constructor(private readonly options: PresenceReporterOptions) {
    options.runtime.store.subscribe(() => this.#sync());
    this.#sync();
  }

  idle(sample: IdleSample): void {
    this.#sample = sample;
    for (const entry of this.#links.values()) entry.activity.sample(sample);
  }

  view(sessions: readonly string[]): void {
    this.#sessions = sessions;
    for (const entry of this.#links.values()) entry.view();
  }

  #sync(): void {
    const { runtime, clock } = this.options;
    const hub = runtime.store.getState();
    for (const [id, entry] of this.#links) {
      const current = hub.domains[id];
      if (current?.ready && current.state.kind === "connected" && current.state.link === entry.link && asks(current.hello?.modules)) continue;
      entry.activity.stop();
      this.#links.delete(id);
    }
    for (const id of hub.order) {
      const entry = hub.domains[id];
      if (this.#links.has(id) || !entry?.ready || entry.state.kind !== "connected" || !entry.hello || !asks(entry.hello.modules)) continue;
      const connection = runtime.link(id);
      if (!connection) continue;
      let last = "";
      let active = false;
      const report = (nextActive?: boolean) => {
        if (nextActive !== undefined) active = nextActive;
        const mine = active ? this.#sessions.flatMap((key) => (unscoped(key)?.hub === id ? [unscoped(key)?.id ?? ""] : [])) : [];
        const sessions = mine.slice(0, PRESENCE_SESSIONS_MAX);
        // Activity already coalesces input at presence_report_interval_ms. Only deduplicate view changes here.
        if (nextActive === undefined && sessions.join() === last) return;
        last = sessions.join();
        runDetached(
          "presence.report",
          call(connection, "presence/report", { active, foreground_session: sessions[0] ?? null, ...(sessions.length > 1 && { foreground_sessions: sessions }) }).catch(() => undefined),
        );
      };
      const activity = new Activity(clock, PushTimingSchema.parse(entry.hello.constants), report);
      this.#links.set(id, { link: entry.state.link, activity, view: report });
      activity.sample(this.#sample);
    }
  }
}
