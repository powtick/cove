// What one page of events makes of the inbox (docs/architecture/inbox.md §2).
import { describe, expect, test } from "bun:test";
import type { EventEnvelope, KnownEvent } from "@agent-bridge/protocol";

import type { Entry } from "../../../src/hub/db/repos/inbox.js";
import type { Notice } from "../../../src/hub/db/repos/notification-model.js";
import { type About, askedKey, endKey, fold, type Step, stepsOf } from "../../../src/hub/modules/inbox/fold.js";
import { COVE_EXT } from "../../../src/ops/types/session.js";

const session = "s";
const at = (minute: number) => `2026-12-29T09:${String(minute).padStart(2, "0")}:00.000Z`;

function notice(kind: Notice["kind"], request: string, minute: number, over: Partial<Notice> = {}): Notice {
  return { domain: "d", session, request, occurrence: at(minute), key: `${kind}/${request}`, id: request, kind, revision: 1, closed: false, event_at: at(minute), ...over };
}
const told = (n: Notice): Step => ({ kind: "notice", notice: n });
const moved = (minute: number, person = true): Step => ({ kind: "moved", at: at(minute), person });

/** Reads pages one after the other, as the hub does, and says what is listed at the end. */
function inbox(over: Partial<About> = {}) {
  const entries = new Map<string, Entry>();
  const about: About = { session, told: { get: () => true } as never, seen: () => false, since: undefined, ...over };
  const read = (...steps: Step[]) => {
    const changed = fold(entries, steps, about);
    for (const entry of changed) entries.set(entry.key, entry);
    return changed.length;
  };
  const mark = (key: string, state: Entry["state"]) => entries.set(key, { ...entries.get(key)!, state });
  const listed = () => [...entries.values()].filter((e) => e.state === "open" || e.state === "later").map((e) => `${e.kind}:${e.request}:${e.state}`);
  return { read, mark, listed, entries };
}

describe("what waits for the person", () => {
  test("a card is there until it is answered, wherever that was", () => {
    const { read, listed, entries } = inbox();
    read(told(notice("pending", "card", 1, { preview: "Which one?", interaction_kind: "question" })));
    expect(listed()).toEqual(["pending:card:open"]);
    expect(entries.get("pending/card")).toMatchObject({ waits: true, preview: "Which one?" });
    // Replayed, nothing is new.
    expect(read(told(notice("pending", "card", 1, { preview: "Which one?", interaction_kind: "question" })))).toBe(0);
    read(told(notice("pending", "card", 1, { revision: 2, closed: true })));
    expect(listed()).toEqual([]);
    expect(read(told(notice("pending", "card", 1)))).toBe(0);
  });

  test("a permission says what it is asked for, not the words every request has", () => {
    const { read, entries } = inbox();
    const asked = { preview: "Would you like to run the following command?", interaction_kind: "permission", subject: "git push -u origin main" };
    read(told(notice("pending", "card", 1, asked)));
    expect(entries.get("pending/card")).toMatchObject({ preview: "git push -u origin main" });
    expect(read(told(notice("pending", "card", 1, asked)))).toBe(0);
  });

  test("put off, it stays there while its title fills in, and comes back when it is asked again", () => {
    const { read, mark, listed } = inbox();
    read(told(notice("pending", "card", 1)));
    mark("pending/card", "later");
    read(told(notice("pending", "card", 1, { revision: 2, preview: "A title" })));
    expect(listed()).toEqual(["pending:card:later"]);
    read(told(notice("pending", "card", 2, { revision: 3 })));
    expect(listed()).toEqual(["pending:card:open"]);
  });

  test("opened and answered in one page, it never shows", () => {
    const { read, listed } = inbox();
    read(told(notice("pending", "card", 1)), told(notice("pending", "card", 1, { revision: 2, closed: true })));
    expect(listed()).toEqual([]);
  });

  test("a question the agent did not stop for goes with its answer, and does not come back once ticked off", () => {
    const { read, mark, listed, entries } = inbox();
    const ask = (item: string): Step => ({ kind: "asked", item, at: at(1), title: "Keep the old name?" });
    read(ask("one"), ask("two"));
    expect(entries.get(askedKey(session, "one"))).toMatchObject({ waits: false, interaction_kind: "question", preview: "Keep the old name?" });
    read({ kind: "answered", item: "one" });
    mark(askedKey(session, "two"), "done");
    read(ask("one"), ask("two"));
    expect(listed()).toEqual([]);
  });

  test("only the person's later message settles async questions, including those put off", () => {
    const { read, mark, listed, entries } = inbox();
    const ask = (item: string, minute: number): Step => ({ kind: "asked", item, at: at(minute), title: "Keep it?" });
    read(ask("one", 1), ask("two", 2), ask("newer", 5), told(notice("pending", "blocking", 1, { interaction_kind: "question" })));
    mark(askedKey(session, "two"), "later");
    expect(read(moved(0), moved(3, false))).toBe(0);
    expect(read(moved(4))).toBe(2);
    expect(listed()).toEqual(["pending:newer:open", "pending:blocking:open"]);
    expect(entries.get(askedKey(session, "two"))?.state).toBe("gone");
    expect(read(ask("two", 2))).toBe(0);
  });

  test("a targeted answer still clears a previous end and error", () => {
    const { read, listed } = inbox();
    read(told(notice("done", "end", 1)), told(notice("error", "failure", 2)));
    expect(listed()).toEqual(["done:end:open", "error:failure:open"]);
    read({ kind: "moved", at: at(3), person: true, targeted: true });
    expect(listed()).toEqual([]);
  });

  test("an error goes once the session works again, whoever set it to work", () => {
    const { read, listed } = inbox();
    read(told(notice("error", "turn", 1)));
    expect(listed()).toEqual(["error:turn:open"]);
    read(moved(0, false));
    expect(listed()).toEqual(["error:turn:open"]);
    read(moved(2, false));
    expect(listed()).toEqual([]);
  });

  test("a message that did not arrive goes when it is sent again, and is there again if that fails too", () => {
    const { read, listed } = inbox();
    read(told(notice("error", "input:x", 1, { revision: 2 })));
    read(told(notice("error", "input:x", 1, { revision: 3, closed: true })));
    expect(listed()).toEqual([]);
    read(told(notice("error", "input:x", 3, { revision: 4 })));
    expect(listed()).toEqual(["error:input:x:open"]);
  });
});

describe("how turns end", () => {
  test("a session has one entry, for the newest end; a late reply fills it in without bringing it back", () => {
    const { read, mark, listed, entries } = inbox();
    read(told(notice("done", "first", 1, { preview: "One." })), told(notice("done", "second", 3)));
    expect(listed()).toEqual(["done:second:open"]);
    read(told(notice("done", "second", 3, { preview: "Two." })));
    expect(entries.get(endKey(session))).toMatchObject({ preview: "Two.", state: "open" });
    mark(endKey(session), "done");
    read(told(notice("done", "second", 3, { preview: "Two, corrected." })), told(notice("done", "first", 1)));
    expect(listed()).toEqual([]);
    read(told(notice("done", "third", 5)));
    expect(listed()).toEqual(["done:third:open"]);
  });

  test("the person's next message takes it away, another session's does not", () => {
    const { read, listed } = inbox();
    read(told(notice("done", "turn", 1)));
    read(moved(2, false));
    expect(listed()).toEqual(["done:turn:open"]);
    read(moved(3));
    expect(listed()).toEqual([]);
  });

  test("what is not the person's to know, or happened before their eyes, or is history, is not there", () => {
    const silent = inbox({ told: new Map([["done/turn", false]]) });
    silent.read(told(notice("done", "turn", 1)));
    const watched = inbox({ seen: () => true });
    watched.read(told(notice("done", "turn", 1)), told(notice("pending", "card", 1)));
    const later = inbox({ since: at(2) });
    later.read(told(notice("done", "old", 1)), told(notice("error", "old", 2)), told(notice("done", "new", 3)));
    expect([silent.listed(), watched.listed(), later.listed()]).toEqual([[], ["pending:card:open"], ["done:new:open"]]);
  });
});

describe("what an event says", () => {
  const item = { id: "i", turn: "t", pos: 1, rev: 1, created_at: at(1), final: true, fallback: "", source: { decoder: "f", decoder_version: "1", channel: "transcript" } };
  const steps = (event: KnownEvent) => stepsOf({ session, epoch: 1, seq: 1, event } as EventEnvelope);
  const from = (kind: string) => ({ [COVE_EXT]: { from: { kind } } });

  test("messages: who wrote them, and which question they answer", () => {
    const said = (origin: string, ext?: object) =>
      steps({ type: "item_added", item: { ...item, actor: { kind: "user" }, body: { type: "user_message", text: "Yes", origin }, ...(ext && { ext }) } as never });
    expect(said("terminal")).toEqual([{ kind: "moved", at: at(1), person: true }]);
    expect(said("client", from("device"))).toEqual([{ kind: "moved", at: at(1), person: true }]);
    expect(said("terminal", from("agent"))).toEqual([{ kind: "moved", at: at(1), person: false }]);
    expect(said("system")).toEqual([{ kind: "moved", at: at(1), person: false }]);
    expect(said("client", { ...from("device"), ["_cove_async"]: { reply_to: "q" } })[0]).toEqual({ kind: "answered", item: "q" });
  });

  test("only a message with a question asks something", () => {
    const wrote = (body: object) => steps({ type: "item_updated", item: { ...item, actor: { kind: "agent" }, body: { type: "agent_message", text: "Text", ...body } } as never });
    expect(wrote({ delivery: "async", questions: [{ title: "Keep it?" }] })).toEqual([{ kind: "asked", item: "i", at: at(1), title: "Keep it?" }]);
    expect(wrote({ delivery: "async" })).toEqual([]);
    expect(wrote({})).toEqual([]);
  });
});
