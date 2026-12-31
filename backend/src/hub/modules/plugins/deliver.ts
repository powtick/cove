// An event has one manual hand-off. Serialize overlapping sets until the winning session is known.
// Calls into a device never hold a database transaction.
import type { FirstInput, JsonObject } from "@agent-bridge/protocol";
import { type OpParams, type OpResult, TERMINAL_AGENT } from "../../../ops/index.js";
import type { SqlDatabase, SqlRunner } from "../../../platform/db.js";
import type { Clock } from "../../../shared/clock.js";
import { TOPIC_NAME_MAX_CHARS } from "../../../shared/constants.js";
import { deliveryEntry, deliveryEvents, failedMessage, previousDelivery, recordMessage, sentMessage } from "../../db/repos/plugin-deliveries.js";
import { consumeEvents } from "../../db/repos/plugin-inbox.js";
import { pluginsById } from "../../db/repos/plugins.js";
import { sessionFacts } from "../../db/repos/sessions.js";
import { getTopic } from "../../db/repos/topics.js";
import { jsonObject } from "../../handlers/context.js";
import { type Outcome, ok, refuse } from "../../outcome.js";
import { chronological, type EventSource, eventMessage } from "./event-message.js";
import type { EventInbox } from "./events.js";

type Request = OpParams<"plugin/deliver">;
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
  return jsonObject({ id: e.id, plugin: e.plugin, name, icon, title: e.title, at: e.at, actor: e.actor?.name, source: e.source?.name, test: e.test });
}

async function sources(tx: SqlRunner, rows: Awaited<ReturnType<typeof deliveryEvents>>) {
  const ids = [...new Set(rows.map((r) => r.event.plugin))];
  const plugins = new Map((await pluginsById(tx, ids)).map((row) => [row.id, row]));
  const events: EventSource[] = [];
  for (const { event, external } of rows) {
    const row = plugins.get(event.plugin);
    if (!row) return undefined;
    const kind = row.manifest.events.find((t) => t.type === event.type)?.name ?? event.type;
    events.push({ event, external, name: row.manifest.name, prefix: row.key, kind, ...(row.account && { account: row.account.name }), ...(row.icon && { icon: row.icon }) });
  }
  events.sort(chronological);
  return events;
}

/** Builds the input and records the same snapshot for a run or a person. */
export async function prepareMessage(
  tx: SqlRunner,
  deps: Ports,
  p: Pick<Request, "events" | "text" | "entry" | "version" | "request_id"> & { topic?: string | undefined },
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
    body = eventMessage(caption, events, deps.newId());
  } catch (err) {
    if (err instanceof RangeError) return refuse("invalid_params", { message: err.message });
    throw err;
  }
  await recordMessage(tx, { id, topic: p.topic, forwarded, request: p.request_id, scope, caption, body, cards: events.map(card), ids: p.events, now: deps.clock.now(), ...(run && { run }) });
  return ok({ title: latest.event.title, input: { input_id: id, parts: [{ type: "text", text: body }] } });
}

export async function sendToSession(db: SqlRunner, session: string, first: FirstInput, dispatch: Dispatch): Promise<Outcome<string>> {
  const facts = await sessionFacts(db, session);
  if (!facts) return refuse("not_found");
  return facts.archived
    ? dispatch("session/resume", jsonObject({ request_id: first.input_id, session, first_input: first }))
    : dispatch("session/prompt", jsonObject({ session, ...first, when_busy: "queue" }));
}

async function send(db: SqlRunner, target: Target, { title, input }: Prepared, dispatch: Dispatch): Promise<Outcome<string>> {
  if (target.kind === "topic" || target.kind === "session") {
    const session = target.kind === "topic" ? (await getTopic(db, target.topic))?.main_session : target.session;
    return session ? sendToSession(db, session, input, dispatch) : refuse("not_found");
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
  readonly #pending = new Map<string, Promise<Outcome<Answer>>>();
  constructor(private readonly deps: Ports) {}

  async deliver(scope: string, p: Request, dispatch: Dispatch, forwarded = false): Promise<Outcome<Answer>> {
    if ((p.entry === undefined) !== (p.version === undefined) || new Set(p.events).size !== p.events.length) return refuse("invalid_params");
    if ("agent" in p.target && p.target.agent === TERMINAL_AGENT) return refuse("invalid_params");
    const previous = p.events.flatMap((id) => this.#pending.get(id) ?? []);
    const sending = Promise.allSettled(previous).then(() => this.#deliver(scope, p, dispatch, forwarded));
    for (const id of p.events) this.#pending.set(id, sending);
    try {
      return await sending;
    } finally {
      for (const id of p.events) if (this.#pending.get(id) === sending) this.#pending.delete(id);
    }
  }

  async #deliver(scope: string, p: Request, dispatch: Dispatch, forwarded = false): Promise<Outcome<Answer>> {
    const { db } = this.deps;
    const saved = await db.transaction((tx) =>
      prepareMessage(tx, this.deps, { ...p, topic: p.target.kind === "topic" ? p.target.topic : undefined }, scope, forwarded ? { forwarded: true } : undefined),
    );
    if (!saved.ok) return saved;
    const input = saved.value.input.input_id;
    const result = await send(db, p.target, saved.value, dispatch);
    if (!result.ok) {
      if (result.error !== "result_unknown") await failedMessage(db, input);
      return result;
    }
    const ids = await db.transaction(async (tx) => {
      await sentMessage(tx, input, result.value, p.target.kind === "new_topic");
      return forwarded ? [] : consumeEvents(tx, p.events, this.deps.clock.now());
    });
    if (ids.length) await this.deps.eventInbox?.changed(ids);
    return ok({ session: result.value, input_id: input });
  }
}

async function manualConflict(tx: SqlRunner, p: Pick<Request, "events" | "entry" | "version">) {
  const existing = await previousDelivery(tx, p.events);
  if (existing) return existing.session ? refuse("conflict", { session: existing.session }) : refuse("result_unknown");
  if (p.entry && (p.version === undefined || !(await deliveryEntry(tx, p.entry, p.version, p.events)))) return refuse("conflict");
}
