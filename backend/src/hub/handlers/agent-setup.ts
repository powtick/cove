// `_cove/agent/install`, `_cove/agent/update`, `_cove/agent/login` and `_cove/agent/login_hinted` routing (docs/architecture/models.md §2,
// api.md §3.4, §4.3).
//
// Translates client `agent/install` / `agent/update` / `agent/login` into node `op_call("agent/setup")`, records the temporary
// terminal in `sessions` with `purpose = 'agent_setup'` inside the gateway's transaction (so `terminal/attach`
// authorizes cleanly, while session lists, archiving and `sessions` topic pushes ignore it), and routes node
// `login_hint` notifications back to the originating client connection alone.
import type { CoveActor, OpParams, OpResult } from "../../ops/index.js";
import { OPS } from "../../ops/index.js";
import type { SqlDatabase } from "../../platform/db.js";
import type { Clock } from "../../shared/clock.js";
import type { AgentSetupParams } from "../../shared/schemas/node.js";
import { getNode } from "../db/repos/nodes.js";
import { insertSession } from "../db/repos/session-writes.js";
import { type Outcome, ok, refuse } from "../outcome.js";
import { type Commit, commitOf } from "../sessions/deps.js";
import { type CallRequest, type Handled, jsonObject, type NodeDeps } from "./context.js";
import { nodeOutcome } from "./worktrees.js";

export interface LoginHintPayload {
  readonly session: string;
  readonly kind: "url" | "device_code";
  readonly url?: string | undefined;
  readonly code?: string | undefined;
}

/** Notification sink delivering `_cove/agent/login_hinted` to the client connection that started the setup. */
export type LoginHintSink = (conn: string, params: LoginHintPayload) => void;

interface ActiveSetupOrigin {
  readonly session: string;
  readonly device: string;
  readonly conn: string;
}

interface SetupSlot extends ActiveSetupOrigin {
  readonly early: Map<LoginHintPayload["kind"], LoginHintPayload>;
  ready: boolean;
  ended: boolean;
}

/** Tracks which client connection initiated each active setup terminal so `login_hint` reaches only it. */
export class AgentSetupRegistry {
  readonly #notify: LoginHintSink;
  readonly #bySession = new Map<string, SetupSlot>();

  constructor(notify: LoginHintSink) {
    this.#notify = notify;
  }

  track(origin: ActiveSetupOrigin): void {
    this.#bySession.set(origin.session, { ...origin, early: new Map(), ready: false, ended: false });
  }

  /** Routes a node's `login_hint` frame to the originating connection if the device matches. */
  onNodeLoginHint(device: string, hint: LoginHintPayload): boolean {
    const origin = this.#bySession.get(hint.session);
    if (origin === undefined || origin.device !== device) return false;
    if (origin.ready) this.#notify(origin.conn, hint);
    else origin.early.set(hint.kind, hint);
    return true;
  }

  /** Bridge output can arrive before the op_call response. Flush early hints only after the setup reply. */
  ready(session: string): void {
    const origin = this.#bySession.get(session);
    if (origin === undefined) return;
    origin.ready = true;
    for (const hint of origin.early.values()) this.#notify(origin.conn, hint);
    origin.early.clear();
    if (origin.ended) this.forgetSession(session);
  }

  ended(session: string): void {
    const origin = this.#bySession.get(session);
    if (origin === undefined) return;
    if (origin.ready) this.forgetSession(session);
    else origin.ended = true;
  }

  forgetSession(session: string): void {
    this.#bySession.delete(session);
  }

  onConnectionClosed(conn: string): void {
    for (const [session, origin] of this.#bySession) {
      if (origin.conn === conn) this.#bySession.delete(session);
    }
  }

  onNodeDisconnected(device: string): void {
    for (const [session, origin] of this.#bySession) {
      if (origin.device === device) this.#bySession.delete(session);
    }
  }
}

export interface AgentSetupDeps extends NodeDeps {
  readonly db: SqlDatabase;
  readonly clock: Clock;
  readonly newId: () => string;
  readonly agentSetups: AgentSetupRegistry;
  readonly commit?: Commit | undefined;
}

export interface AgentSetupCaller {
  readonly actor: CoveActor;
  readonly connection?: { readonly id: string; isOpen(): boolean } | undefined;
}

async function runAgentSetup(
  deps: AgentSetupDeps,
  caller: AgentSetupCaller,
  kind: AgentSetupParams["kind"],
  params: OpParams<"agent/install">,
  request?: CallRequest,
): Promise<Outcome<Handled<OpResult<"agent/install">>>> {
  const node = await getNode(deps.db, params.device);
  if (node === undefined || node.removed_at !== null) return refuse("not_found");

  const session = deps.newId();
  const connection = caller.connection;
  const tracks = kind === "login" && connection?.isOpen() === true;
  if (tracks) deps.agentSetups.track({ session, device: params.device, conn: connection.id });
  let recorded = false;
  try {
    const answer = await deps.nodes.call(params.device, "agent/setup", jsonObject({ kind, agent: params.agent, session }), request);
    const started = nodeOutcome(OPS["agent/install"].result, answer, request);
    if (!started.ok) return started;
    if (started.value.session !== session) return refuse("internal");

    await commitOf(deps)((tx) => insertSession(tx, { id: session, device: params.device, created_by: caller.actor, request_id: params.request_id, purpose: "agent_setup" }, deps.clock.now()));
    recorded = true;
    // No sessions effect: the setup terminal is attachable but never listed.
    return ok({ result: { session }, ...(tracks ? { effects: { agent_setup: session } } : {}) });
  } finally {
    if (tracks && !recorded) deps.agentSetups.forgetSession(session);
  }
}

/** Start an installation terminal for the app. */
export function agentInstall(deps: AgentSetupDeps, caller: AgentSetupCaller, params: OpParams<"agent/install">, request?: CallRequest): Promise<Outcome<Handled<OpResult<"agent/install">>>> {
  return runAgentSetup(deps, caller, "install", params, request);
}

/** Start an update terminal for the app. */
export function agentUpdate(deps: AgentSetupDeps, caller: AgentSetupCaller, params: OpParams<"agent/update">, request?: CallRequest): Promise<Outcome<Handled<OpResult<"agent/update">>>> {
  return runAgentSetup(deps, caller, "update", params, request);
}

/** Start a login terminal for the app. */
export function agentLogin(deps: AgentSetupDeps, caller: AgentSetupCaller, params: OpParams<"agent/login">, request?: CallRequest): Promise<Outcome<Handled<OpResult<"agent/login">>>> {
  return runAgentSetup(deps, caller, "login", params, request);
}
