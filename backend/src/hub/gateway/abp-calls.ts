// The ABP operation path shared by `/abp` and `cli_call`. Only the reply transport differs.
import { type Ext, FirstInputSchema, isJsonObject, type MethodCategory } from "@agent-bridge/protocol";
import type { Response } from "@agent-bridge/wire";

import type { ServiceSwitchReceipt, Stamp } from "../../ops/index.js";
import { NODE_PROTOCOL_STEER } from "../../shared/constants.js";
import { switchForPrompt } from "../db/repos/session-services.js";
import type { SessionFactsRow } from "../db/repos/sessions.js";
import type { Effects } from "../handlers/context.js";
import { jsonObject } from "../handlers/context.js";
import { executePendingServiceSwitch } from "../handlers/switch-service.js";
import { type Outcome, ok, refuse } from "../outcome.js";
import { archiveOrphanClose } from "../sessions/archive.js";
import { takenBack } from "../sessions/delegations.js";
import { recordFork } from "../sessions/fork.js";
import { authoredInput } from "../sessions/letter.js";
import { modelInput, sessionImages } from "../sessions/model.js";
import { COVE_EXT, type Stamps, stampExt } from "../stamp.js";
import { admitWrite } from "../topics/moving.js";
import { auditAbp } from "./calls.js";
import { lookUp } from "./facts.js";
import { abpErrorName, extOf, type Params, stringOf } from "./frames.js";
import type { OpDeps } from "./ops.js";
import { actorOf, callerOf, decideAbp, type Principal, type Stage } from "./policy/index.js";
import { type ConfirmedFork, isSessionWrite, prepareSessionWrite } from "./session-write.js";

/** The facts to keep until the aggregator answers. */
export interface ForwardedAbp {
  readonly requestId?: string | undefined;
  readonly method: string;
  readonly session?: string | undefined;
  readonly category?: MethodCategory | undefined;
  readonly fork?: ConfirmedFork | undefined;
  readonly answer?: { interaction: string; occurrence: string } | undefined;
  readonly closeExt?: Ext | undefined;
  readonly terminate?: boolean | undefined;
}

interface Route<T> {
  readonly principal: Principal;
  readonly stage: Stage;
  readonly isOpen: () => boolean;
  readonly send: (call: ForwardedAbp, params: Params | undefined) => Promise<T>;
}

type ForwardResult<T> = Outcome<T | undefined> | { readonly ok: false; readonly error: "method_not_found"; readonly data?: never };

export class AbpCalls {
  readonly #deps: OpDeps;
  readonly #applyEffects: (effects: Effects | undefined) => Promise<void>;
  readonly #releaseFileWatches: (work: Promise<void>, session?: string) => void;

  constructor(deps: OpDeps, applyEffects: (effects: Effects | undefined) => Promise<void>, releaseFileWatches: (work: Promise<void>, session?: string) => void) {
    this.#deps = deps;
    this.#applyEffects = applyEffects;
    this.#releaseFileWatches = releaseFileWatches;
  }

  async forward<T>(route: Route<T>, method: string, params: Params | undefined): Promise<ForwardResult<T>> {
    const { principal, stage } = route;
    const { db } = this.#deps;
    const looked = await lookUp(db, params);
    const ext = extOf(params);
    const requestId = stringOf(params, "idempotency_key") ?? stringOf(params, "input_id");
    const decision = decideAbp({ method, stage, principal, ...(ext === undefined ? {} : { ext }) });
    if (decision.kind === "unknown") return { ok: false, error: "method_not_found" };
    const { category } = decision;
    const session = looked.session?.id;
    if (decision.kind === "refuse" || (method === "session/set_meta" && isJsonObject(params) && Object.hasOwn(params, "archived"))) {
      const error = decision.kind === "refuse" ? decision.error : "forbidden";
      if (error === "forbidden") await auditAbp(this.#deps, { principal, method, category, session, error, requestId });
      return refuse(error, category === undefined || error !== "forbidden" ? undefined : { category });
    }
    if (decision.kind !== "pass") return refuse("internal");
    // The CLI's ABP allowlist operates on registered sessions. App connections also have non-session methods.
    if (callerOf(principal) === "cli" && session === undefined) return refuse("not_found");
    const closed = isSessionWrite(method) ? (unwritable(principal, looked.session) ?? this.#tooOld(params, looked.session)) : undefined;
    if (closed) {
      await auditAbp(this.#deps, { principal, method, session, category, error: closed.error, requestId });
      return closed;
    }
    const terminate = method === "session/close" && stringOf(params, "mode") === "terminate";
    const answer = answeredCard(method, params);
    return this.#admit(route, { method, category, session, terminate, answer, requestId }, params, decision.stamps);
  }

  async #admit<T>(route: Route<T>, call: ForwardedAbp, params: Params | undefined, fields: readonly Stamp[]): Promise<ForwardResult<T>> {
    const { session, method, answer } = call;
    if (!session || (!isSessionWrite(method) && !answer)) return this.#dispatch(route, call, params, fields);
    const release = admitWrite(this.#deps.db, session);
    if (!release) return refuse("conflict", { reason: "topic_moving", retryable: true });
    try {
      return await this.#dispatch(route, call, params, fields);
    } finally {
      release();
    }
  }

  /** A node from before steering in one request does not know the word for it. */
  #tooOld(params: Params | undefined, session: SessionFactsRow | undefined): ReturnType<typeof refuse> | undefined {
    if (session === undefined || stringOf(params, "when_busy") !== "steer") return undefined;
    const protocol = this.#deps.nodeProtocol?.(session.device);
    return protocol !== undefined && protocol < NODE_PROTOCOL_STEER ? refuse("capability_missing") : undefined;
  }

  async #dispatch<T>(route: Route<T>, call: ForwardedAbp, params: Params | undefined, fields: readonly Stamp[]): Promise<ForwardResult<T>> {
    const { principal } = route;
    const { method, category, session } = call;
    const audit = (error: string) => auditAbp(this.#deps, { principal, method, category, session, error, requestId: call.requestId });
    const prepared = await prepareSessionWrite(this.#deps, principal, method, params);
    if (!prepared.ok) {
      if (category !== undefined && category !== "read") await audit(prepared.error);
      return prepared;
    }
    const fork = prepared.value;
    const stamps = fork === undefined ? this.#stampValues(principal) : { session: fork.plan.stamp, launch: fork.plan.launch };
    const preview = method === "session/fork" && fork === undefined;
    const paramsWithExt = stampParams(params, stampExt(extOf(params), preview ? [] : fields, stamps));
    const forward = async (record?: ServiceSwitchReceipt): Promise<ForwardResult<T>> => {
      if (!route.isOpen()) return ok(undefined);
      const stamped = await this.#input(principal, method, paramsWithExt, session, fork);
      if (!stamped.ok) return stamped;
      const outgoing = record ? withSwitchReceipt(stamped.value, record) : stamped.value;
      return ok(route.isOpen() ? await route.send({ ...call, fork, ...(call.terminate && { closeExt: extOf(paramsWithExt) }) }, outgoing) : undefined);
    };
    if (method !== "session/prompt" || session === undefined) return forward();
    return this.#beforePrompt(session, paramsWithExt, route.isOpen, forward, audit);
  }

  async #input(principal: Principal, method: string, params: Params | undefined, session: string | undefined, fork?: ConfirmedFork): Promise<Outcome<Params | undefined>> {
    if (!isJsonObject(params)) return ok(params);
    const nested = method === "session/fork" && params.first_input !== undefined;
    if (!nested && method !== "session/prompt" && method !== "session/steer") return ok(params);
    const raw = nested ? params.first_input : params;
    const hasImage = isJsonObject(raw) && Array.isArray(raw.parts) && raw.parts.some((p) => isJsonObject(p) && p.type === "image");
    const eventInput = principal.kind === "task" || stringOf(params, "input_id")?.startsWith("event/");
    if (!nested && !hasImage && principal.kind !== "agent" && !eventInput) return ok(params);
    const input = FirstInputSchema.safeParse(raw);
    if (!input.success) return refuse("invalid_params");
    let images = fork?.plan.selection.image_input;
    if (hasImage && !nested && session !== undefined) images = await sessionImages(this.#deps.db, session);
    const parts = modelInput(input.data, images);
    const letter = jsonObject(await authoredInput(this.#deps.db, actorOf(principal), parts));
    return ok(nested ? { ...params, first_input: letter } : { ...params, ...letter });
  }

  #beforePrompt<T>(
    session: string,
    params: Params | undefined,
    isOpen: () => boolean,
    forward: (record?: ServiceSwitchReceipt) => Promise<ForwardResult<T>>,
    audit: (error: string) => Promise<void>,
  ): Promise<ForwardResult<T>> {
    return this.#deps.switchCoordinator.withLock(session, async () => {
      if (!isOpen()) return ok(undefined);
      const input = stringOf(params, "input_id");
      if (!input) return refuse("invalid_params");
      const pending = await switchForPrompt(this.#deps.db, session, input);
      if (pending === undefined) return forward();
      const { outcome, effects } = await executePendingServiceSwitch(this.#deps, session, input, pending);
      await this.#applyEffects(effects);
      if (outcome.ok) return forward(outcome.value);
      await audit(outcome.error);
      return outcome;
    });
  }

  /** Applies the answer's side effects. True means an authorized orphan close is an idempotent success. */
  async answered(principal: Principal, f: ForwardedAbp, message: Response): Promise<boolean> {
    if (f.fork !== undefined) {
      const { caller, plan } = f.fork;
      const recorded = await recordFork(this.#deps, caller, plan, "result" in message ? message : {});
      await this.#applyEffects(recorded.effects);
    }
    const error = "error" in message ? abpErrorName(message.error.data) : undefined;
    if ("result" in message && f.session && f.answer) await this.#deps.push?.answered(f.session, f.answer.interaction, f.answer.occurrence);
    if ("result" in message && f.session && principal.kind === "agent") await takenBack(this.#deps.db, f.session, principal.session, withdrawnInputs(f, message.result));
    const orphan = await this.#archiveMissingClose(f, error);
    if (f.category !== undefined && f.category !== "read") {
      await auditAbp(this.#deps, { principal, method: f.method, category: f.category, session: f.session, requestId: f.requestId, error: orphan ? undefined : error });
    }
    return orphan;
  }

  #stampValues(principal: Principal): Stamps {
    const actor = actorOf(principal);
    return {
      from: actor,
      by: { actor, via: principal.kind === "client" ? "app" : "cli" },
      session: { created_by: actor },
      launch: this.#deps.newId(),
    };
  }

  async #archiveMissingClose(f: ForwardedAbp, error: string | undefined): Promise<boolean> {
    const { session } = f;
    if (!f.terminate || session === undefined) return false;
    const archived = await archiveOrphanClose(this.#deps, session, error, f.closeExt);
    if (archived === undefined) return false;
    this.#deps.agentSetups.ended(session);
    if (archived.result.archived_at !== undefined) {
      this.#releaseFileWatches(this.#deps.fsWatches.onSessionArchived(session), session);
    }
    await this.#applyEffects(archived.effects);
    return true;
  }
}

/** The inputs a cancel or an interrupt took out of the queue, as far as the caller is told. */
function withdrawnInputs({ method, requestId }: ForwardedAbp, result: unknown): string[] {
  if (method !== "input/cancel" && method !== "session/interrupt") return [];
  const returned = isJsonObject(result) && Array.isArray(result.returned) ? result.returned : [];
  return [method === "input/cancel" ? requestId : undefined, ...returned.map((input) => (isJsonObject(input) ? input.id : undefined))].filter((id) => typeof id === "string");
}

/**
 * Why nothing can be written to a session. An agent that still writes to a topic's former main session is told who took
 * over from it; the user, who sees which session it is, writes to it as to any other.
 */
function unwritable(principal: Principal, session: SessionFactsRow | undefined): ReturnType<typeof refuse> | undefined {
  if (session?.replaced_by && callerOf(principal) === "cli") return refuse("session_replaced", { session: session.replaced_by });
  return session?.archived ? refuse("archived") : undefined;
}

/** Add only to the final, hub-stamped input, including messages transformed for agents or attachments. */
function withSwitchReceipt(params: Params | undefined, record: ServiceSwitchReceipt): Params | undefined {
  if (!isJsonObject(params)) return params;
  const ext = extOf(params);
  const cove = ext?.[COVE_EXT];
  return { ...params, ext: { ...ext, [COVE_EXT]: { ...(isJsonObject(cove) ? cove : {}), service_switch: jsonObject(record) } } };
}

function answeredCard(method: string, params: Params | undefined) {
  if (method !== "interaction/respond" && method !== "interaction/approve_edited") return undefined;
  const interaction = stringOf(params, "interaction");
  const occurrence = stringOf(params, "occurrence");
  return interaction && occurrence ? { interaction, occurrence } : undefined;
}

/** The params as they go on: `ext` replaced by what the gateway stamped, or left out when nothing remains. */
function stampParams(params: Params | undefined, ext: Ext | undefined): Params | undefined {
  if (params === undefined) return ext === undefined ? undefined : { ext };
  if (Array.isArray(params)) return params;
  const { ext: _dropped, ...rest } = params;
  return ext === undefined ? rest : { ...rest, ext };
}
