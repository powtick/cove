// Serialize overlapping selections. An explicit repeat must name the latest completed hand-off.
// Calls into a device never hold a database transaction.
import { canonicalJson, type FirstInput, isJsonObject, type JsonObject } from "@agent-bridge/protocol";
import { isErrorName, type OpParams, type OpResult, TERMINAL_AGENT } from "../../../ops/index.js";
import { sha256Hex } from "../../../platform/crypto.js";
import type { SqlDatabase, SqlRunner } from "../../../platform/db.js";
import type { Clock } from "../../../shared/clock.js";
import { REQUEST_KEEP_MS, TOPIC_NAME_MAX_CHARS } from "../../../shared/constants.js";
import {
  acceptedInput,
  cardMembers,
  deliveryEntry,
  deliveryEvents,
  deliveryReceipt,
  failedMessage,
  type ManualRoute,
  messageMembers,
  previousDelivery,
  recordMessage,
  sentMessage,
} from "../../db/repos/plugin-deliveries.js";
import { consumeEvents } from "../../db/repos/plugin-inbox.js";
import { pluginsById } from "../../db/repos/plugins.js";
import { getRequest } from "../../db/repos/requests.js";
import { sessionFacts } from "../../db/repos/sessions.js";
import { getTopic } from "../../db/repos/topics.js";
import { jsonObject } from "../../handlers/context.js";
import { type Outcome, ok, refuse } from "../../outcome.js";
import { chronological, type EventSource, eventMessage } from "./event-message.js";
import type { EventInbox } from "./events.js";

type Request = OpParams<"plugin/deliver">;
type Selected = Request & { events: string[] };
type Answer = OpResult<"plugin/deliver">;
type Target = Request["target"];
type Dispatch = (method: "session/create" | "session/resume" | "topic/start" | "session/prompt", params: JsonObject) => Promise<Outcome<string>>;

interface Ports {
  eventInbox?: EventInbox | undefined;
  db: SqlDatabase;
  clock: Clock;
  newId: () => string;
}

interface Prepared {
  input: FirstInput;
  title: string;
}

function card({ event: e, name, icon }: EventSource): JsonObject {
  return jsonObject({ id: e.id, plugin: e.plugin, name: e.account ? name + " · " + e.account.name : name, icon, title: e.title, at: e.at, actor: e.actor?.name, source: e.source?.name, test: e.test });
}

async function sources(tx: SqlRunner, rows: Awaited<ReturnType<typeof deliveryEvents>>) {
  const ids = [...new Set(rows.map((r) => r.event.plugin))];
  const plugins = new Map((await pluginsById(tx, ids)).map((row) => [row.id, row]));
  const events: EventSource[] = [];
  for (const { event, external } of rows) {
    const row = plugins.get(event.plugin);
    if (!row) return undefined;
    const kind = row.manifest.events.find((t) => t.type === event.type)?.name ?? event.type;
    events.push({ event, external, name: row.manifest.name, prefix: row.key, kind, ...(event.account && { account: event.account.name }), ...(row.icon && { icon: row.icon }) });
  }
  events.sort(chronological);
  return events;
}

/** Builds the input and records the same snapshot for a run or a person. */
export async function prepareMessage(
  tx: SqlRunner,
  deps: Ports,
  p: Pick<Selected, "again" | "events" | "text" | "entry" | "version" | "request_id"> & { topic?: string | undefined; route?: ManualRoute | undefined },
  scope: string,
  origin?: string | { forwarded: true },
): Promise<Outcome<Prepared>> {
  const run = typeof origin === "string" ? origin : undefined;
  const forwarded = typeof origin === "object";
  const rows = await deliveryEvents(tx, p.events);
  if (rows.length !== p.events.length) return refuse("not_found");
  if (!run && !forwarded) {
    const blocked = await manualConflict(tx, p);
    if (blocked) return blocked;
  }
  const events = await sources(tx, rows);
  if (!events) return refuse("not_found");
  const latest = events.at(-1);
  if (!latest) return refuse("invalid_params");
  const id = run ?? "event/" + deps.newId();
  const caption = p.text ?? "";
  let body: string;
  try {
    body = eventMessage(caption, events, p.route?.marker ?? deps.newId());
  } catch (err) {
    if (err instanceof RangeError) return refuse("invalid_params", { message: err.message });
    throw err;
  }
  await recordMessage(tx, {
    id,
    route: p.route,
    again: p.again,
    topic: p.topic,
    forwarded,
    request: p.request_id,
    scope,
    caption,
    body,
    cards: events.map(card),
    ids: p.events,
    now: deps.clock.now(),
    ...(run && { run }),
  });
  return ok({ title: latest.event.title, input: { input_id: id, parts: [{ type: "text", text: body }] } });
}

async function resolveRoute(db: SqlRunner, target: Target): Promise<Outcome<Pick<ManualRoute, "session" | "resume">>> {
  if (target.kind !== "topic" && target.kind !== "session") return ok({ resume: false });
  const session = target.kind === "topic" ? (await getTopic(db, target.topic))?.main_session : target.session;
  if (!session) return refuse("not_found");
  const facts = await sessionFacts(db, session);
  return facts ? ok({ session, resume: facts.archived }) : refuse("not_found");
}

async function send(target: Target, { title, input }: Prepared, route: Pick<ManualRoute, "session" | "resume">, dispatch: Dispatch): Promise<Outcome<string>> {
  if (target.kind === "topic" || target.kind === "session") {
    const session = route.session;
    if (!session) return refuse("not_found");
    return route.resume
      ? dispatch("session/resume", jsonObject({ request_id: input.input_id, session, first_input: input }))
      : dispatch("session/prompt", jsonObject({ session, ...input, when_busy: "queue" }));
  }
  const { kind, ...launch } = target;
  const first = { ...launch, title: launch.title ?? title, request_id: input.input_id, first_input: input };
  if (kind === "new_session") return dispatch("session/create", jsonObject(first));
  const name =
    target.topic_name ??
    title
      .trim()
      .slice(0, TOPIC_NAME_MAX_CHARS)
      .replace(/[\uD800-\uDBFF]$/, "");
  return dispatch("topic/start", jsonObject({ ...first, topic_name: name }));
}

export class Deliveries {
  readonly #requests = new Map<string, { hash: string; answer: Promise<Outcome<Answer>> }>();
  readonly #pending = new Map<string, Promise<Outcome<Answer>>>();
  constructor(private readonly deps: Ports) {}

  async deliver(scope: string, p: Request, dispatch: Dispatch, forwarded = false): Promise<Outcome<Answer>> {
    if (p.events && new Set(p.events).size !== p.events.length) return refuse("invalid_params");
    if ("agent" in p.target && p.target.agent === TERMINAL_AGENT) return refuse("invalid_params");
    const key = JSON.stringify([scope, p.request_id]);
    const hash = sha256Hex(canonicalJson(jsonObject(p)));
    const active = this.#requests.get(key);
    if (active) return active.hash === hash ? active.answer : refuse("idempotency_mismatch");
    const sending = this.#queue(scope, p, dispatch, forwarded ? undefined : hash);
    this.#requests.set(key, { hash, answer: sending });
    try {
      return await sending;
    } finally {
      this.#requests.delete(key);
    }
  }

  async #queue(scope: string, p: Request, dispatch: Dispatch, hash?: string): Promise<Outcome<Answer>> {
    const { db } = this.deps;
    const events = p.events ?? (p.entry && p.through ? await cardMembers(db, p.entry, p.through) : p.again ? await messageMembers(db, p.again) : []);
    if (!events.length) return refuse(p.again ? "conflict" : "invalid_params");
    const previous = events.flatMap((id) => this.#pending.get(id) ?? []);
    const sending = Promise.allSettled(previous).then(() => this.#deliver(scope, { ...p, events }, dispatch, hash));
    for (const id of events) this.#pending.set(id, sending);
    try {
      return await sending;
    } finally {
      for (const id of events) if (this.#pending.get(id) === sending) this.#pending.delete(id);
    }
  }

  async #deliver(scope: string, p: Selected, dispatch: Dispatch, hash?: string): Promise<Outcome<Answer>> {
    const { db } = this.deps;
    const saved = await db.transaction(async (tx) => {
      const receipt = hash && (await deliveryReceipt(tx, scope, p.request_id));
      if (receipt) return ok({ receipt });
      const target = await resolveRoute(tx, p.target);
      if (!target.ok) return target;
      const route = { ...target.value, hash: hash ?? "", marker: this.deps.newId() };
      const prepared = await prepareMessage(
        tx,
        this.deps,
        { ...p, topic: p.target.kind === "topic" ? p.target.topic : undefined, route: hash ? route : undefined },
        scope,
        hash ? undefined : { forwarded: true },
      );
      return prepared.ok ? ok({ prepared: prepared.value, route }) : prepared;
    });
    if (!saved.ok) return saved;
    let idsToConsume = p.events;
    let input: string;
    let result: Outcome<string>;
    if ("receipt" in saved.value) {
      const { receipt } = saved.value;
      input = receipt.input;
      if (receipt.route.hash !== hash) return refuse("idempotency_mismatch");
      if (receipt.sent) return ok({ session: receipt.sent, input_id: input });
      // A restart may find different Inbox membership. Always resume the original snapshot.
      idsToConsume = await messageMembers(db, input);
      result = await this.#resume(scope, { ...p, events: idsToConsume }, receipt, dispatch);
    } else {
      const { prepared, route } = saved.value;
      input = prepared.input.input_id;
      result = await send(p.target, prepared, route, dispatch);
    }
    if (!result.ok) {
      if (result.error === "result_unknown" || result.error === "request_in_progress") return refuse("result_unknown", { request_id: p.request_id });
      await failedMessage(db, input);
      return result;
    }
    const ids = await db.transaction(async (tx) => {
      await sentMessage(tx, input, result.value, p.target.kind === "new_topic");
      return hash === undefined ? [] : consumeEvents(tx, idsToConsume, this.deps.clock.now());
    });
    if (ids.length) await this.deps.eventInbox?.changed(ids);
    return ok({ session: result.value, input_id: input });
  }

  /** Only an explicit repeat comes here. A nested create, start or resume has its own request.
   * The bridge keys a prompt by the original input id in the original session. */
  async #resume(scope: string, p: Selected, receipt: NonNullable<Awaited<ReturnType<typeof deliveryReceipt>>>, dispatch: Dispatch): Promise<Outcome<string>> {
    const { db, clock } = this.deps;
    const { route, input } = receipt;
    if (route.session && (await acceptedInput(db, route.session, input))) return ok(route.session);
    const child = await getRequest(db, scope, input);
    if (child?.state === "done") {
      const session = isJsonObject(child.result) && isJsonObject(child.result.session) && child.result.session.id;
      return typeof session === "string" ? ok(session) : refuse("result_unknown");
    }
    if (child?.state === "failed") {
      const error = isJsonObject(child.result) && child.result.name;
      return typeof error === "string" && isErrorName(error) ? refuse(error) : refuse("result_unknown");
    }
    if (!route.session && receipt.opened) return ok(receipt.opened);
    if (child || clock.now().getTime() - Date.parse(receipt.created) >= REQUEST_KEEP_MS) return refuse("result_unknown");
    const rows = await db.transaction((tx) => deliveryEvents(tx, p.events));
    if (rows.length !== p.events.length) return refuse("result_unknown");
    const events = await sources(db, rows);
    const latest = events?.at(-1);
    if (!events || !latest) return refuse("result_unknown");
    const text = eventMessage(p.text ?? "", events, route.marker);
    if (sha256Hex(text) !== receipt.digest) return refuse("result_unknown");
    const prepared = { title: latest.event.title, input: { input_id: input, parts: [{ type: "text" as const, text }] } };
    return send(p.target, prepared, route, dispatch);
  }
}

async function manualConflict(tx: SqlRunner, p: Pick<Selected, "events" | "entry" | "version" | "again">) {
  const existing = await previousDelivery(tx, p.events, p.again);
  if (existing) {
    if (!existing.session) return refuse("result_unknown");
    if (existing.input_id !== p.again) return refuse("conflict", { session: existing.session, input_id: existing.input_id });
    if (existing.members !== p.events.length) return refuse("conflict");
  } else if (p.again) return refuse("conflict");
  if (p.entry && !(await deliveryEntry(tx, p.entry, p.version, p.events))) return refuse("conflict");
}
