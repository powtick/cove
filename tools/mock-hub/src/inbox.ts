// The inbox of the mock hub: the hub's rules (docs/architecture/inbox.md) in short, worked out from a session whenever
// it changes. What was over before the mock started is history, as on a hub.
import { isJsonObject, knownEvent, knownItemBody } from "@agent-bridge/protocol";
import { type InboxEntry, OPS, type OpName, type OpParams } from "@cove/backend/ops";

import { MockError, paginate, toJson } from "./protocol.js";
import type { HubListeners, MockSessionRecord, MockState } from "./state.js";

export interface MockInboxEntry {
  readonly id: string;
  readonly session: string;
  kind: InboxEntry["kind"];
  /** `gone`: dealt with, or something newer took its place. */
  state: "open" | "later" | "done" | "gone";
  version: number;
  request: string;
  occurrence: string;
  interaction_kind?: string;
  waits: boolean;
  preview?: string;
  at: string;
}

type Found = Omit<MockInboxEntry, "id" | "session" | "state" | "version">;

const listed = (entry: MockInboxEntry) => entry.state === "open" || entry.state === "later";

function viewOf(state: MockState, { state: is, ...entry }: MockInboxEntry): InboxEntry {
  const rec = state.sessions.get(entry.session);
  const device = rec && state.devices.get(rec.device)?.name;
  return {
    ...entry,
    state: is,
    title: rec?.session.title ?? entry.session,
    ...(rec?.topic !== undefined && { topic: rec.topic }),
    ...(device !== undefined && { device }),
    ...(rec && { agent: rec.session.agent.id }),
    seen: rec?.seen_at !== undefined && rec.seen_at >= entry.at,
  };
}

function push(state: MockState, listeners: HubListeners, entry: MockInboxEntry): void {
  listeners.onTopicChange("inbox", undefined, state.topicLog.append(listed(entry) ? { upserts: [viewOf(state, entry)] } : { removes: [entry.id] }, "inbox"));
}

/** What waits in a session right now, by the id its entry has. */
function waiting(rec: MockSessionRecord): Map<string, Found> {
  const cards = rec.interactions.filter((card) => card.state === "pending");
  const result = new Map<string, Found>(
    cards.map((card) => [
      `${rec.id}/${card.id}`,
      { kind: "pending", request: card.id, occurrence: card.occurrence, interaction_kind: card.kind, waits: true, preview: card.subject?.summary || card.prompt || card.title, at: card.created_at },
    ]),
  );
  const sent = new Map<string, string>();
  for (const env of rec.events) {
    if (env.epoch !== rec.epoch || env.event.type !== "input_updated") continue;
    const event = knownEvent(env.event);
    if (event?.type === "input_updated") sent.set(event.input.id, event.input.created_at);
  }
  let replied = "";
  const answered = new Set<string>();
  for (const item of rec.items) {
    if (item.hidden || item.parent) continue;
    const body = knownItemBody(item.body);
    if (body?.type === "user_message") {
      const mark = item.ext?._cove_async;
      if (isJsonObject(mark) && typeof mark.reply_to === "string") {
        answered.add(mark.reply_to);
        continue;
      }
      const cove = item.ext?._cove;
      const from = isJsonObject(cove) && isJsonObject(cove.from) ? cove.from.kind : undefined;
      const at = (body.input_id && sent.get(body.input_id)) ?? item.created_at;
      if ((from === undefined ? body.origin === "terminal" : from === "device") && at > replied) replied = at;
    }
    if (body?.type !== "agent_message" || body.delivery !== "async" || !item.final || !body.questions?.length) continue;
    result.set(`${rec.id}/asked/${item.id}`, {
      kind: "pending",
      request: item.id,
      occurrence: item.created_at,
      interaction_kind: "question",
      waits: false,
      preview: body.questions[0]!.title,
      at: item.created_at,
    });
  }
  for (const [id, entry] of result) if (!entry.waits && (entry.at <= replied || answered.has(entry.request))) result.delete(id);
  return result;
}

/** How its newest turn ended, if that is the person's to know. */
function ended(state: MockState, rec: MockSessionRecord): Found | undefined {
  const turn = rec.turns.at(-1);
  if (turn?.ended_at === undefined || (turn.status !== "completed" && turn.status !== "failed")) return undefined;
  const asked = rec.items.filter((item) => item.turn === turn.id && item.body.type === "user_message");
  const from = (asked.at(-1)?.ext?._cove as { from?: { kind?: string } } | undefined)?.from?.kind;
  const main = [...state.topics.values()].some((topic) => topic.main_session === rec.id);
  if (turn.status === "completed" && from === "agent" && !main) return undefined;
  const reply = rec.items.filter((item) => item.turn === turn.id && item.body.type === "agent_message").at(-1);
  const preview = turn.error?.message ?? (reply?.body as { text?: string } | undefined)?.text?.split("\n")[0];
  return { kind: turn.status === "failed" ? "error" : "done", request: turn.id, occurrence: turn.started_at, waits: false, ...(preview && { preview }), at: turn.ended_at };
}

/** Brings the entries of a session in line with it; `begin` takes the end it has as history. */
export function syncInbox(state: MockState, listeners: HubListeners | undefined, rec: MockSessionRecord, begin = false): void {
  if (rec.purpose !== undefined) return;
  const now = rec.archived_at ? new Map<string, Found>() : waiting(rec);
  const end = ended(state, rec);
  if (end) now.set(`${rec.id}/end`, end);
  for (const [id, found] of now) {
    const old = state.inbox.get(id);
    if (old && old.request === found.request && old.occurrence === found.occurrence) {
      if (old.preview === found.preview) continue;
      Object.assign(old, found, { version: old.version + 1 });
    } else {
      const is = begin && found.kind !== "pending" ? "gone" : "open";
      state.inbox.set(id, { ...found, id, session: rec.id, state: is, version: (old?.version ?? 0) + 1 });
    }
    const entry = state.inbox.get(id);
    if (entry && listeners) push(state, listeners, entry);
  }
  // Answered, cancelled, or at work again.
  for (const entry of state.inbox.values()) {
    if (entry.session !== rec.id || !listed(entry) || now.has(entry.id)) continue;
    entry.state = "gone";
    entry.version += 1;
    if (listeners) push(state, listeners, entry);
  }
}

/** What a session ended with leaves the inbox once the person has seen it; `through`: up to then. */
export function readEnd(state: MockState, listeners: HubListeners, session: string, through?: string): void {
  for (const entry of state.inbox.values()) {
    if (entry.session !== session || entry.kind !== "done" || entry.state !== "open" || (through !== undefined && through < entry.at)) continue;
    entry.state = "gone";
    entry.version += 1;
    push(state, listeners, entry);
  }
}

type InboxOp = Extract<OpName, `inbox/${string}`>;
const MARKS = { "inbox/done": "done", "inbox/later": "later", "inbox/restore": "open" } as const;

/** Every `_cove/inbox/*` operation; anything else is `undefined`. */
export function dispatchInboxOp(on: { readonly state: MockState; readonly listeners: HubListeners }, op: OpName, params: Record<string, unknown>): { readonly result: unknown } | undefined {
  if (!isInboxOp(op)) return undefined;
  if (op === "inbox/list") return { result: list(on.state, OPS[op].params.parse(params)) };
  return { result: mark(on, op, OPS[op].params.parse(params)) };
}

function isInboxOp(op: OpName): op is InboxOp {
  return op === "inbox/list" || Object.hasOwn(MARKS, op);
}

function list(state: MockState, p: OpParams<"inbox/list">) {
  const entries = [...state.inbox.values()].filter(listed).sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id));
  return {
    ...paginate(
      entries.map((entry) => viewOf(state, entry)),
      p.after,
      p.limit,
    ),
    cursor: state.topicLog.cursor("inbox"),
  };
}

function mark({ state, listeners }: { readonly state: MockState; readonly listeners: HubListeners }, op: keyof typeof MARKS, p: OpParams<"inbox/done">) {
  const entry = state.inbox.get(p.entry);
  if (!entry) throw new MockError("not_found", `inbox entry ${p.entry} not found`);
  if (entry.state === "gone") throw new MockError("conflict", "the entry is over");
  if (entry.version !== p.version) throw new MockError("conflict", "inbox entry version mismatch", { current: toJson(viewOf(state, entry)) });
  if (op === "inbox/done" && entry.waits) throw new MockError("forbidden", "the agent waits for an answer");
  entry.state = MARKS[op];
  entry.version += 1;
  push(state, listeners, entry);
  return { entry: viewOf(state, entry) };
}
