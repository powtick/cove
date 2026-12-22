/*
 * An agent being installed, updated or signed in to (modules §4). It runs on the node, whichever client started it and
 * whether or not this window is open, so what the node reports leads. The window adds only what it did itself: which
 * setup it started, whether on its own (its terminal shows at once) or with all others (folded unless it fails), and
 * what was closed here.
 */

export type SetupKind = "install" | "update" | "login";

/** One agent on a node. `logged_in` null: the node cannot tell (only “Sign In” is offered). */
export type AgentInfo = {
  agent: string;
  id?: string;
  name?: string;
  installed?: boolean;
  version: string;
  /** A newer version than the installed one, when the node knows of one. */
  latest?: string;
  logged_in: boolean | null;
  /** What runs in a setup terminal on the node now. */
  setup?: { kind: SetupKind; session: string; pastesCode?: boolean };
  /** The last install or update, when it failed. */
  failed?: { kind: SetupKind; session: string; output: string };
  /** The session of the last setup that ended, however it did. None from an older node, nor while the node is away. */
  finished?: string;
  /** When the node looked at it. */
  checkedAt?: string;
};

/** A setup started from this window. */
export interface OwnSetup {
  readonly kind: SetupKind;
  /** The setup terminal; none until the hub answered. */
  readonly session?: string;
  /** Started for all at once. */
  readonly quiet: boolean;
  /** `ended`: the node reports how it failed. `failed`: a sign-in that ended without the agent being signed in. */
  readonly state: "running" | "stopping" | "ended" | "failed";
  /** The agent's `finished` when this one started. */
  readonly before?: string;
  /** `checkedAt` of the last report that had this one running. */
  readonly seen?: string;
}

/** What the sign-in terminal asks for, as the node recognized it (`_cove/agent/login_hinted`). */
export interface LoginHint {
  readonly link?: string;
  readonly code?: string;
}

export interface SetupView {
  readonly kind: SetupKind;
  readonly state: "running" | "stopping" | "failed";
  readonly session: string | undefined;
  /** What shows under the row: the terminal itself, the output the node kept, or nothing. */
  readonly under: "terminal" | "output" | null;
  readonly output: string;
  readonly pastesCode: boolean;
}

/** What an agent's row offers besides signing in: installing it, or updating it when its node knows a newer version. */
export const offerOf = (agent: AgentInfo): "install" | "update" | null => (agent.installed === false ? "install" : agent.latest ? "update" : null);

const NONE = { output: "", pastesCode: false };

/** The setup an agent's row shows, if any. */
export function setupView(agent: AgentInfo, own: OwnSetup | undefined, closed: Readonly<Record<string, true>>): SetupView | null {
  if (agent.setup) return running(agent.setup, own);
  if (own?.state === "running" || own?.state === "stopping")
    return { ...NONE, kind: own.kind, state: own.state, session: own.session, under: own.session !== undefined && !own.quiet ? "terminal" : null };
  const { failed } = agent;
  if (failed && !closed[failed.session]) {
    const under = own?.session === failed.session && !own.quiet ? "terminal" : "output";
    return { ...NONE, kind: failed.kind, state: "failed", session: failed.session, under, output: failed.output };
  }
  if (own?.state === "failed" && agent.logged_in === false) return { ...NONE, kind: own.kind, state: "failed", session: own.session, under: "terminal" };
  return null;
}

/** One the node reports running. */
function running(setup: NonNullable<AgentInfo["setup"]>, own: OwnSetup | undefined): SetupView {
  // Until the hub answered, the one running can only be ours or the one ours will join.
  const mine = own !== undefined && (own.session === undefined || own.session === setup.session) ? own : undefined;
  // A sign-in waits for someone: its terminal shows wherever it was started.
  const under = setup.kind === "login" || (mine !== undefined && !mine.quiet) ? "terminal" : null;
  return { ...NONE, kind: setup.kind, state: mine?.state === "stopping" ? "stopping" : "running", session: setup.session, under, pastesCode: setup.pastesCode === true };
}

/**
 * Whether the node says that a setup started here is over. A report without `setup` alone does not: there is none either
 * while the node is away, nor from the hub's own records right after it is back.
 */
function over(own: OwnSetup, agent: AgentInfo): boolean {
  if (agent.setup) return false;
  if (agent.finished !== undefined) return agent.finished === own.session || agent.finished !== own.before;
  // A node or hub without `finished`: it had this one running, and the node has looked at the agent again since.
  return own.seen !== undefined && agent.checkedAt !== undefined && agent.checkedAt > own.seen;
}

/** What becomes of a setup started here when its node reports again; `undefined` when there is nothing left to show. */
function settled(own: OwnSetup, agent: AgentInfo): OwnSetup | undefined {
  if (own.state === "ended" || own.state === "failed") return own;
  if (!over(own, agent)) {
    const seen = own.session !== undefined && own.session === agent.setup?.session ? agent.checkedAt : undefined;
    return seen === undefined || seen === own.seen ? own : { ...own, seen };
  }
  if (own.state === "stopping") return undefined;
  if (own.session !== undefined && agent.failed?.session === own.session) return { ...own, state: "ended" };
  // A sign-in's end is not reported: the agent is signed in now, or it is not.
  return own.kind === "login" && agent.logged_in === false ? { ...own, state: "failed" } : undefined;
}

/** What this window keeps of the setups it started: them, by agent, and what their sign-ins ask for, by session. */
export interface Kept {
  readonly setups: Readonly<Record<string, OwnSetup>>;
  readonly loginHints: Readonly<Record<string, LoginHint>>;
}

/** Lets go of what is over, and of the links and codes with it. Nothing is while its node is `away`. The same `kept` when all of it stays. */
export function settle(kept: Kept, agents: readonly { readonly key: string; readonly agent: AgentInfo; readonly away: boolean }[]): Kept {
  const running = new Set(agents.map(({ agent }) => agent.setup?.session));
  const finished = new Set(agents.map(({ agent }) => agent.finished));
  // A link can come before the hub's answer names the session it belongs to.
  let waiting = false;
  const setups: Record<string, OwnSetup> = {};
  for (const { key, agent, away } of agents) {
    const own = kept.setups[key];
    const left = own && (away ? own : settled(own, agent));
    if (left === undefined) continue;
    setups[key] = left;
    if (left.state === "ended" || left.state === "failed") continue;
    if (left.session === undefined) waiting = true;
    else running.add(left.session);
  }
  const loginHints = Object.fromEntries(Object.entries(kept.loginHints).filter(([session]) => !finished.has(session) && (waiting || running.has(session))));
  const same = <T>(a: Readonly<Record<string, T>>, b: Readonly<Record<string, T>>) => Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([key, value]) => b[key] === value);
  return same(setups, kept.setups) && same(loginHints, kept.loginHints) ? kept : { setups, loginHints };
}
