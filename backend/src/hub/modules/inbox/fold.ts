// What a session's events make of its inbox entries (docs/architecture/inbox.md §2): one entry for each matter. Pure.
import { type EventEnvelope, type Item, isJsonObject, knownEvent, knownItemBody } from "@agent-bridge/protocol";

import { COVE_EXT } from "../../../ops/types/session.js";
import type { Entry, EntryState } from "../../db/repos/inbox.js";
import type { Notice } from "../../db/repos/notification-model.js";
import { relevant } from "../../notices/notice.js";
import { preview } from "../../sessions/reply.js";

export type Step =
  | { readonly kind: "notice"; readonly notice: Notice }
  /** The agent asked something and went on working. */
  | { readonly kind: "asked"; readonly item: string; readonly at: string; readonly title: string }
  | { readonly kind: "answered"; readonly item: string }
  /** The session went on: a new turn, or a message, from the person or somebody else. */
  | { readonly kind: "moved"; readonly at: string; readonly person: boolean; readonly targeted?: true; readonly input?: string; readonly sentAt?: string };

export interface About {
  readonly session: string;
  /** Whether the regular end of a turn is the person's to know, by its notice's key. */
  readonly told: ReadonlyMap<string, boolean>;
  /** The person has the session in front of them, or has seen it since. */
  readonly seen: (at: string) => boolean;
  /** Ends and errors from before it are history. */
  readonly since: string | undefined;
}

export const askedKey = (session: string, item: string) => `${session}/asked/${item}`;
/** A session has one entry for how its turns end, whichever turn it is. */
export const endKey = (session: string) => `${session}/end`;

/** Whether an event can change the inbox at all: most of what an agent writes does not. */
export const concernsInbox = (env: EventEnvelope): boolean => relevant(env) || stepsOf(env).length > 0;

/** What else an event says about the entries of its session, besides its notice. */
export function stepsOf(env: EventEnvelope): Step[] {
  const event = knownEvent(env.event);
  if (event?.type === "turn_started") return [{ kind: "moved", at: event.turn.started_at, person: false }];
  if (event?.type !== "item_added" && event?.type !== "item_updated") return [];
  const { item } = event;
  const body = knownItemBody(item.body);
  if (item.parent || item.hidden) return [];
  if (body?.type === "agent_message" && body.delivery === "async" && item.final) {
    const title = body.questions?.[0]?.title;
    return title === undefined ? [] : [{ kind: "asked", item: item.id, at: item.created_at, title }];
  }
  if (body?.type !== "user_message") return [];
  const answered = answerTo(item);
  return [
    ...(answered === undefined ? [] : [{ kind: "answered" as const, item: answered }]),
    { kind: "moved", at: item.created_at, person: byPerson(item, body.origin), ...(answered !== undefined && { targeted: true as const }), ...(body.input_id && { input: body.input_id }) },
  ];
}

/** The question this message answers, as every client marks it (api.md §3.2). */
export function answerTo(item: Pick<Item, "ext">): string | undefined {
  const mark = item.ext?._cove_async;
  return isJsonObject(mark) && typeof mark.reply_to === "string" ? mark.reply_to : undefined;
}

function byPerson(item: Item, origin: string): boolean {
  const cove = item.ext?.[COVE_EXT];
  const from = isJsonObject(cove) && isJsonObject(cove.from) ? cove.from.kind : undefined;
  return from === undefined ? origin === "terminal" : from === "device";
}

/** Takes the steps in order; returns the entries that are different afterwards. */
export function fold(before: ReadonlyMap<string, Entry>, steps: readonly Step[], about: About): Entry[] {
  const now = new Map(before);
  for (const step of steps) for (const entry of take(now, step, about)) now.set(entry.key, entry);
  return [...now.values()].filter((entry) => entry !== before.get(entry.key));
}

const listed = (entry: Entry | undefined): entry is Entry => entry?.state === "open" || entry?.state === "later";

function take(now: ReadonlyMap<string, Entry>, step: Step, about: About): Entry[] {
  if (step.kind === "notice") {
    const { notice } = step;
    if (notice.kind === "pending") return waiting(now.get(notice.key), notice);
    if (about.since !== undefined && notice.event_at <= about.since) return [];
    return notice.kind === "done" ? ended(now.get(endKey(about.session)), notice, about) : failed(now.get(notice.key), notice);
  }
  if (step.kind === "asked") return asked(now.get(askedKey(about.session, step.item)), step, about);
  if (step.kind === "answered") return gone(now.get(askedKey(about.session, step.item)));
  // A targeted answer still settles an end or error. Only an ordinary message settles other questions.
  return [...now.values()]
    .filter((entry) => {
      if (entry.session !== about.session || entry.event_at > step.at || entry.interaction_kind === "plugin") return false;
      const question = entry.kind === "pending" && entry.interaction_kind === "question" && !entry.waits;
      if (question) return step.person && !step.targeted && entry.event_at <= (step.sentAt ?? step.at);
      return entry.kind === "error" || (step.person && entry.kind === "done");
    })
    .flatMap(gone);
}

function gone(entry: Entry | undefined): Entry[] {
  return listed(entry) ? [{ ...entry, state: "gone" }] : [];
}

/** What the entry says. A permission request names what it is for: its own words are often the same for every one. */
const textOf = (notice: Notice): string | undefined => notice.subject ?? notice.preview;

function entryOf(notice: Notice, state: EntryState, key = notice.key): Entry {
  const { kind, session, request, occurrence, revision, interaction_kind, background, event_at } = notice;
  return { key, kind, session, request, occurrence, revision, interaction_kind, waits: kind === "pending", background, preview: textOf(notice), state, event_at };
}

/** A card. Shown again, it is something new on the same matter and comes back by itself. */
function waiting(old: Entry | undefined, notice: Notice): Entry[] {
  if (old && notice.revision < old.revision) return [];
  if (notice.closed) return gone(old);
  if (!old || old.occurrence !== notice.occurrence) return [entryOf(notice, "open")];
  if (!listed(old) || (old.preview === textOf(notice) && old.interaction_kind === notice.interaction_kind)) return [];
  return [entryOf(notice, old.state)];
}

function asked(old: Entry | undefined, { item, at, title }: Extract<Step, { kind: "asked" }>, { session, since }: About): Entry[] {
  if (old || (since !== undefined && at <= since)) return [];
  const key = askedKey(session, item);
  return [{ key, kind: "pending", session, request: item, occurrence: at, revision: 1, interaction_kind: "question", waits: false, preview: preview(title), state: "open", event_at: at }];
}

function failed(old: Entry | undefined, notice: Notice): Entry[] {
  if (notice.closed) return gone(old);
  // A message sent again can fail again.
  if (old && (notice.revision <= old.revision || listed(old))) return [];
  return [entryOf(notice, "open")];
}

/** The newest end takes the place of the one before. One the person watched happen is nothing new to them. */
function ended(old: Entry | undefined, notice: Notice, about: About): Entry[] {
  const key = endKey(about.session);
  if (old?.request === notice.request) {
    // Its answer can come late. That does not bring back what is ticked off.
    return old.preview === notice.preview || notice.preview === undefined ? [] : [{ ...old, preview: notice.preview }];
  }
  if ((old && notice.event_at < old.event_at) || about.told.get(notice.key) !== true) return [];
  return [entryOf(notice, about.seen(notice.event_at) ? "gone" : "open", key)];
}
