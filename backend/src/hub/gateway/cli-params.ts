// Resolve only CLI references. App calls, node-authenticated caller ids and issued letter ids keep their wire meaning.
import { isJsonObject, type JsonObject, type JsonValue } from "@agent-bridge/protocol";
import { addressCliSession } from "../../ops/cli-session.js";
import { isCliAbpMethod, OPS } from "../../ops/index.js";
import type { SqlRunner } from "../../platform/db.js";
import { cliLaunchMode } from "../../shared/agent-modes.js";
import { resolveSessionRef } from "../db/repos/session-names.js";
import { topicsNamed } from "../db/repos/topics.js";
import { jsonObject, type NodeDeps } from "../handlers/context.js";
import { type Outcome, ok, refuse } from "../outcome.js";
import { resolveProviderRef } from "../services/repo.js";
import { sessionSummary } from "../sessions/model.js";
import { isOpName } from "./calls.js";
import { cliAnswer } from "./cli-answer.js";
import { eventSourceId, namedTopic } from "./cli-events.js";
import { cliCreateParams, cliDevice, cliRepoBranchesParams, cliTaskParams, cliWorktreeCreateParams, cliWorktreeRemoveParams } from "./cli-places.js";
import { stringOf } from "./frames.js";
import type { Principal } from "./policy/index.js";

function jsonParams(resolved: Outcome<object>): Outcome<JsonValue> {
  return resolved.ok ? ok(jsonObject(resolved.value)) : resolved;
}

export async function cliParams(deps: NodeDeps & { db: SqlRunner }, principal: Principal, method: string, params: JsonValue): Promise<Outcome<JsonValue>> {
  const { db } = deps;
  if (method === "session/create") return jsonParams(await cliCreateParams(deps, principal, params));
  if (!isJsonObject(params)) return ok(params);
  const event = await eventParameters(deps, principal, method, params);
  if (event) return event;
  const resolved = await projectParams(db, principal, method, params);
  if (resolved) return resolved;
  if (method === "task/create" || method === "task/update") return jsonParams(await cliTaskParams(deps, principal, method, params));
  // Raw calls with an explicit workspace or worktree ID need no directory resolution.
  if ("cwd" in params) {
    if (method === "repo/branches") return jsonParams(await cliRepoBranchesParams(db, principal, params));
    if (method === "worktree/create") return jsonParams(await cliWorktreeCreateParams(db, principal, params));
    if (method === "worktree/remove") return jsonParams(await cliWorktreeRemoveParams(db, principal, params));
  }
  if (isOpName(method)) {
    const spec = OPS[method];
    if (!spec.callers.includes("cli") || !spec.params.safeParse(params).success) return ok(params);
  } else if (!isCliAbpMethod(method)) return ok(params);
  const refs = await resolveCliRefs(db, method, params);
  return method === "interaction/respond" && refs.ok ? cliAnswer(db, refs.value) : refs;
}

async function resolveCliRefs(db: SqlRunner, method: string, params: JsonObject): Promise<Outcome<JsonObject>> {
  let addressed = params;
  const topic = method === "topic/get" ? stringOf(params, "topic") : undefined;
  if (topic !== undefined) {
    const [named, another] = await topicsNamed(db, topic);
    if (named && another && named.id !== topic) return refuse("conflict", { message: "several topics have this name; use a topic id" });
    return ok({ ...params, topic: named?.id ?? topic });
  }
  const session = stringOf(params, "session");
  if (session !== undefined) {
    const id = await resolveSessionRef(db, session);
    if (!id.ok) return id;
    if (id.value !== session) addressed = addressCliSession(method, params, id.value);
    if (method === "session/resume") return ok(await cliResumeParams(db, id.value, addressed));
  }
  const by = method === "session/list" ? stringOf(params, "by") : undefined;
  if (by !== undefined && by !== "me") {
    const creator = await resolveSessionRef(db, by);
    if (!creator.ok) return creator;
    addressed = { ...addressed, by: creator.value };
  }
  return ok(addressed);
}

async function cliResumeParams(db: SqlRunner, session: string, params: JsonObject): Promise<JsonObject> {
  const service = stringOf(params, "service");
  const config = isJsonObject(params.config) ? params.config : undefined;
  const mode = stringOf(config, "mode");
  const mapBypass = mode === "bypass";
  if (service === undefined && !mapBypass) return params;
  const summary = await sessionSummary(db, session);
  if (!summary) return params;
  const agent = summary.agent.id;
  return {
    ...params,
    ...(service !== undefined && { service: await resolveProviderRef(db, agent, service) }),
    ...(mapBypass && { config: { ...config, mode: cliLaunchMode(agent, mode) ?? mode } }),
  };
}

async function eventParameters(deps: NodeDeps & { db: SqlRunner }, principal: Principal, method: string, params: JsonObject): Promise<Outcome<JsonValue> | undefined> {
  const { db } = deps;
  if (method === "session/prompt" && typeof params.topic === "string") {
    const { topic, ...letter } = params;
    const resolved = await namedTopic(db, topic);
    return resolved.ok ? ok(addressCliSession(method, letter, resolved.value.main_session)) : resolved;
  }
  if (method === "plugin/events" && typeof params.plugin === "string" && typeof params.source === "string") {
    const resolved = await eventSourceId(db, params.plugin, stringOf(params, "type"), params.source, stringOf(params, "account"));
    return resolved.ok ? ok({ ...params, source: resolved.value }) : resolved;
  }
  if (method === "plugin/forward" && isJsonObject(params.target) && params.target.kind === "new_session") {
    const created = await cliCreateParams(deps, principal, { ...params.target, request_id: params.request_id ?? "" });
    if (!created.ok) return created;
    const { request_id: _request, form: _form, first_input: _first, ...target } = created.value;
    return ok({ ...params, target: jsonObject({ ...target, kind: "new_session" }) });
  }
}

async function projectParams(db: SqlRunner, principal: Principal, method: string, params: JsonObject) {
  if (method === "topic/get" && params.topic === undefined) {
    if (principal.kind !== "agent") return refuse("invalid_params");
    const id = (await db.query("select topic_id from sessions where id=$1", [principal.session])).rows[0]?.topic_id;
    return typeof id === "string" ? ok({ topic: id }) : refuse("not_found");
  }
  if (method === "repo/add") {
    const device = await cliDevice(db, principal, stringOf(params, "device"));
    return device ? ok({ ...params, device }) : refuse("not_found");
  }
  return undefined;
}
