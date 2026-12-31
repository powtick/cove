// A create has no session to subscribe to until its reply. Only the link that sent it gets these notifications.
import type { Session, SessionStatus } from "@agent-bridge/protocol";
import type { SessionLaunchProgress } from "@cove/backend/ops";
import { createStore } from "zustand/vanilla";
import { agentOf } from "../../../shared/agents";
import type { Transcript } from "../conversation";
import { fileSize } from "../ui/file-size";

type Work = NonNullable<Transcript["working"]>;
type Request = { session?: string; step?: Work };
export type Launch = { readonly pending: boolean; readonly step: Work; readonly starting: boolean; readonly run?: string | undefined };

const launchStore = () => createStore<{ requests: ReadonlyMap<string, Work>; sessions: ReadonlyMap<string, Launch> }>()(() => ({ requests: new Map(), sessions: new Map() }));

export const NO_LAUNCH = launchStore();

function stepOf(progress: SessionLaunchProgress, since: string): Work {
  switch (progress.stage) {
    case "creating_session": {
      const copy = progress.copy;
      if (!copy) return { kind: progress.stage, since };
      if (!copy.bytes) return { kind: "copying_home", since };
      const amount = copy.total_bytes !== undefined && copy.total_bytes > 0 ? `${Math.min(100, Math.floor((100 * copy.bytes) / copy.total_bytes))}%` : fileSize(copy.bytes);
      return { kind: "copying_home", object: amount, since };
    }
    case "creating_worktree":
      return { kind: progress.stage, object: progress.worktree_name, since };
    case "starting_agent":
      return { kind: "starting", object: agentOf(progress.agent), since };
    default:
      return { kind: progress.stage, since };
  }
}

export function awaitingPrompt(session: Session, status?: SessionStatus): boolean {
  return session.state.presence === "starting" || (session.state.presence === "live" && status?.awaiting_prompt === true);
}

export class Launches {
  readonly store = launchStore();
  readonly #pending = new Map<string, Request>();

  /** An event hand-off returns a session id, not a session snapshot. */
  async delivery<T>(requestId: string, send: () => Promise<T>): Promise<T> {
    this.#pending.set(requestId, {});
    try {
      return await send();
    } finally {
      this.#pending.delete(requestId);
      const requests = new Map(this.store.getState().requests);
      requests.delete(requestId);
      this.store.setState({ requests });
    }
  }

  /** Never infer a stage from the request. Its id and, on resume, the conversation to show it in, are all we know. */
  async run<T extends { session: Session }>(requestId: string, session: string | undefined, send: () => Promise<T>): Promise<T> {
    const request: Request = session ? { session } : {};
    this.#pending.set(requestId, request);
    let result: T | undefined;
    try {
      result = await send();
      return result;
    } finally {
      if (this.#pending.get(requestId) === request) {
        this.#pending.delete(requestId);
        const { requests, sessions } = this.store.getState();
        const next = new Map(sessions);
        if (session) next.delete(session);
        if (result) {
          // Keep the original clock across the handoff. Only fresh session evidence can show this step after the reply.
          const { id, agent, state } = result.session;
          const step: Work = session ? { kind: "resuming_session", since: state.since } : { kind: "starting", object: agentOf(agent.id), since: state.since };
          next.set(id, { pending: false, run: result.session.run?.id, step: request.step?.kind === step.kind ? request.step : step, starting: state.presence === "starting" });
        }
        const rest = new Map(requests);
        rest.delete(requestId);
        this.store.setState({ requests: rest, sessions: next });
      }
    }
  }

  progress(progress: SessionLaunchProgress, now: number): void {
    const request = this.#pending.get(progress.request_id);
    if (!request || !!request.session !== (progress.stage === "resuming_session")) return;
    const step = stepOf(progress, new Date(now).toISOString());
    if (request.step?.kind === step.kind && request.step.object === step.object) return;
    if (request.step?.kind === "copying_home" && step.kind === request.step.kind) step.since = request.step.since;
    request.step = step;
    const { requests, sessions } = this.store.getState();
    if (request.session) this.store.setState({ sessions: new Map(sessions).set(request.session, { pending: true, step, starting: false }) });
    else this.store.setState({ requests: new Map(requests).set(progress.request_id, step) });
  }

  observed(session: Session, status: SessionStatus | undefined, previous?: SessionStatus): void {
    const { sessions } = this.store.getState();
    const launch = sessions.get(session.id);
    if (!launch || launch.pending) return;
    // A live session can precede its first awaiting_prompt patch. Keep the run's clock dormant until
    // we see the wait end or evidence of work. A different run must never inherit a resume label.
    const same = !launch.run || !session.run || launch.run === session.run.id;
    const dormant = session.state.presence === "live" && session.state.activity !== "working" && !previous?.awaiting_prompt && status?.awaiting_prompt !== false;
    const next = new Map(sessions);
    if (same && (awaitingPrompt(session, status) || dormant)) {
      if (!launch.starting) return;
      next.set(session.id, { ...launch, starting: false });
    } else next.delete(session.id);
    this.store.setState({ sessions: next });
  }

  disconnected(): void {
    this.#pending.clear();
    this.store.setState({ requests: new Map(), sessions: new Map([...this.store.getState().sessions].filter(([, l]) => !l.pending)) });
  }
}
