// One `_cove` operation through the gateway's steps (docs/architecture/operations.md §1): read the facts, decide,
// claim the request id, run the handler, record the request's outcome and the audit entry. Every entry point uses
// this: client connections, the command line a node forwards, scheduled tasks.
import { canonicalJson, isJsonObject, type JsonObject, type JsonValue } from "@agent-bridge/protocol";

import * as z from "zod";

import { type ErrorName, OPS, type OpName, opMethod, RequestId } from "../../ops/index.js";
import { isLockFailure } from "../../platform/db.js";
import { errorCodeForLog, type Logger, noopLogger } from "../../shared/log.js";
import { insertAudit } from "../db/repos/audit.js";
import type { Caller, CallRequest, Effects, HandlerDeps } from "../handlers/context.js";
import { type Outcome, refuse } from "../outcome.js";
import { requestScopeOf } from "../stamp.js";
import { lookUp } from "./facts.js";
import { stringOf } from "./frames.js";
import { OP_HANDLERS, type OpConnection, type OpDeps } from "./ops.js";
import { actorOf, decideOp, deviceOf, type Principal, type Stage } from "./policy/index.js";
import { claim, finish, paramsHash } from "./requests.js";

interface CallContext {
  readonly stage?: Stage;
  readonly connection?: OpConnection;
  readonly requestId?: string;
}

interface Called {
  readonly outcome: Outcome<JsonValue>;
  /** What to push and close once the answer is out. */
  readonly effects?: Effects | undefined;
}

const OP_NAMES: ReadonlySet<string> = new Set(Object.keys(OPS));

export function isOpName(name: string): name is OpName {
  return OP_NAMES.has(name);
}

/** Operations whose `request_id` is the caller's idempotency key (`RequestId` in `ops/`), not a field they read. */
const KEYED: ReadonlySet<string> = new Set([
  "plugin/send_test",
  "task/update",
  ...Object.entries(OPS)
    .filter(([, spec]) => spec.params instanceof z.ZodObject && Reflect.get(spec.params.shape, "request_id") === RequestId)
    .map(([name]) => name),
]);

/** Operations that answer with the session they opened. */
const OPENS: ReadonlySet<OpName> = new Set<OpName>(["session/create", "topic/start", "topic/replace"]);

/** Fields that name what an operation acted on, for the audit log's `target`. */
const TARGET_FIELDS = ["device", "client", "task", "run", "workspace", "worktree", "provider", "model", "service", "plugin", "library", "topic"] as const;

export class OpCalls {
  readonly #deps: OpDeps;
  readonly #log: Logger;

  constructor(deps: OpDeps, log: Logger = noopLogger) {
    this.#deps = deps;
    this.#log = log;
  }

  /** Runs `op` for `principal`; refusals come back as outcomes, so does a failure of the hub itself (`internal`). */
  async call(principal: Principal, op: OpName, params: JsonValue | undefined, context: CallContext = {}): Promise<Called> {
    const { stage = "ready", connection } = context;
    const logFailure = (code: string) => {
      const fields = isJsonObject(params) ? params : undefined;
      const session = stringOf(fields, "session") ?? (principal.kind === "agent" ? principal.session : undefined);
      const requestId = KEYED.has(op) ? stringOf(fields, "request_id") : undefined;
      this.#log.error("op_failed", { op, code, ...(session && { session }), request_id: requestId ?? context.requestId ?? this.#deps.newId() });
    };
    try {
      const setting = op === "domain/update_settings" ? stringOf(isJsonObject(params) ? params : undefined, "key") : undefined;
      const module = setting === "backup" || setting === "automations" ? setting : OPS[op].module;
      if (stage === "ready" && module !== null && !this.#deps.modules.includes(module)) return { outcome: refuse("module_disabled", { module }) };
      const result = await this.#call(principal, op, params, stage, connection);
      if (!result) {
        logFailure("op_handler_missing");
        return { outcome: refuse("internal") };
      }
      if (!result.outcome.ok && result.outcome.error === "internal") logFailure("op_returned_internal");
      return result;
    } catch (error) {
      if (isLockFailure(error)) return { outcome: refuse("db_busy") };
      // Validation and driver messages can contain credentials or user input.
      logFailure(errorCodeForLog(error));
      return { outcome: refuse("internal") };
    } finally {
      // Replays and refusals never reach the handler that normally consumes the batch.
      if (op === "plugin/call_tool" && isJsonObject(params) && typeof params.transfer === "string") await this.#deps.plugins?.inputs.cancel(deviceOf(principal), params.transfer);
    }
  }

  async #call(principal: Principal, op: OpName, params: JsonValue | undefined, stage: Stage, connection: OpConnection | undefined): Promise<Called | undefined> {
    const object = isJsonObject(params) ? params : undefined;
    // Malformed input is refused before anything is looked up: it says nothing about what exists.
    if (!OPS[op].params.safeParse(params ?? {}).success) return { outcome: refuse("invalid_params") };
    const looked = await lookUp(this.#deps.db, object);
    const decision = decideOp({ op, stage, principal });
    const audit = (outcome: Outcome<JsonValue>, requestId?: string) => {
      const result = outcome.ok && isJsonObject(outcome.value) ? outcome.value : undefined;
      const created = OPENS.has(op) && isJsonObject(result?.session) ? stringOf(result.session, "id") : undefined;
      return this.#audit({ principal, op, params: object, session: created ?? looked.session?.id, device: looked.device, outcome, request_id: requestId });
    };
    if (decision.kind === "refuse") {
      const outcome = refuse(decision.error);
      if (decision.error === "forbidden") await audit(outcome);
      return { outcome };
    }
    const run = OP_HANDLERS.get(op);
    if (run === undefined) return undefined;
    // The hub acting for itself goes through the handlers directly, not through this entry.
    if (principal.kind === "system") return { outcome: refuse("forbidden") };
    const actor = actorOf(principal);
    const caller: Caller = { ...(principal.kind === "client" ? { client: principal.client } : {}), scope: requestScopeOf(actor) };
    const requestId = KEYED.has(op) ? stringOf(object, "request_id") : undefined;
    const request: CallRequest | undefined = requestId === undefined ? undefined : { scope: caller.scope, request_id: requestId };
    if (request !== undefined) {
      const claimed = await this.#claim(request, op, params);
      if (claimed.kind === "answer") return { outcome: claimed.outcome };
    }
    const out = await run(
      {
        deps: this.#deps,
        caller,
        connection,
        actor,
        device: deviceOf(principal),
        ...(looked.devicePlatform === undefined ? {} : { devicePlatform: looked.devicePlatform }),
        session: looked.session,
        request,
      },
      params,
    );
    const outcome: Outcome<JsonValue> = out.ok ? { ok: true, value: out.value.result } : out;
    if (request !== undefined) await finish(this.#deps.db, this.#deps.clock, request, outcome, OPS[op].secret_result);
    if (OPS[op].audit) await audit(outcome, requestId);
    return { outcome, effects: out.ok ? out.value.effects : undefined };
  }

  async #claim(request: CallRequest, op: OpName, params: JsonValue | undefined) {
    if (op === "plugin/call_tool" && isJsonObject(params) && typeof params.transfer === "string") {
      const transfer = this.#deps.plugins?.inputs.fingerprint(params.transfer);
      if (transfer) params = { ...params, transfer };
    }
    const hash = op === "provider/create" || op === "model/create" ? this.#deps.secretBox.requestFingerprint(op, canonicalJson(params ?? null)) : paramsHash(params);
    const claimed = await claim(this.#deps.db, this.#deps.clock, request, { op: opMethod(op), hash, secretResult: OPS[op].secret_result });
    // Only after checking caller, method and fingerprint. Matching card submissions join the
    // active delivery or resume its durable child request using the original input id.
    if (op === "plugin/deliver" && claimed.kind === "answer" && !claimed.outcome.ok && (claimed.outcome.error === "request_in_progress" || claimed.outcome.error === "result_unknown"))
      return { kind: "new" } as const;
    return claimed;
  }

  async #audit(entry: OpAudit): Promise<void> {
    await insertAudit(this.#deps.db, {
      id: this.#deps.newId(),
      at: this.#deps.clock.now(),
      actor: actorOf(entry.principal),
      op: opMethod(entry.op),
      session: entry.session,
      target: entry.device ?? targetOf(entry.params),
      outcome: entry.outcome.ok ? "ok" : "error",
      error: entry.outcome.ok ? undefined : entry.outcome.error,
      request_id: entry.request_id,
    });
  }
}

/** The audit entry of one operation call. */
interface OpAudit {
  readonly principal: Principal;
  readonly op: OpName;
  readonly params: JsonObject | undefined;
  readonly session: string | undefined;
  readonly device: string | undefined;
  readonly outcome: Outcome<unknown>;
  readonly request_id: string | undefined;
}

function targetOf(params: JsonObject | undefined): string | undefined {
  for (const field of TARGET_FIELDS) {
    const value = stringOf(params, field);
    if (value !== undefined) return value;
  }
  return undefined;
}

/** The audit entry of an ABP method the gateway let through or refused. */
export interface AbpAudit {
  readonly requestId?: string | undefined;
  readonly principal: Principal;
  readonly method: string;
  readonly category?: string | undefined;
  readonly session?: string | undefined;
  readonly error?: ErrorName | string | undefined;
}

export async function auditAbp(deps: HandlerDeps, entry: AbpAudit): Promise<void> {
  await insertAudit(deps.db, {
    id: deps.newId(),
    at: deps.clock.now(),
    actor: actorOf(entry.principal),
    op: entry.method,
    category: entry.category,
    session: entry.session,
    outcome: entry.error === undefined ? "ok" : "error",
    error: entry.error,
    request_id: entry.requestId,
  });
}
