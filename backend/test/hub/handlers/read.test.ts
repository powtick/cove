// `session/read` at the handler (docs/architecture/api.md §3.2, agent-comms.md “Reading, waiting and control”): the default
// "last reply" selection, whole turns, and the two ways `screen` fails when its node cannot answer.
import { describe, expect, test } from "bun:test";
import { type Item, ItemSchema, type Turn, TurnSchema } from "@agent-bridge/protocol";

import type { NodeCalls } from "../../../src/hub/handlers/context.js";
import { readLetter, type SessionReads, type SessionTurns, sessionRead } from "../../../src/hub/handlers/read.js";

import { openSchemaDatabase } from "../../db/database.js";

const NOW = "2030-01-07T08:00:00.000Z";
const DEVICE = "dev-1";

function turn(id: string, pos: number): Turn {
  return TurnSchema.parse({ id, pos, initiator: { kind: "user" }, status: "completed", started_at: NOW });
}

function item(turnId: string, pos: number, body: Record<string, unknown>): Item {
  return ItemSchema.parse({
    id: `${turnId}-${pos}`,
    turn: turnId,
    pos,
    rev: 1,
    actor: { kind: "user" },
    created_at: NOW,
    final: true,
    fallback: "",
    body,
    source: { decoder: "fixture", decoder_version: "1", channel: "transcript" },
  });
}

const user = (turnId: string, pos: number, text: string) => item(turnId, pos, { type: "user_message", text, origin: "client" });
const reply = (turnId: string, pos: number, text: string, phase?: "commentary" | "final") => item(turnId, pos, { type: "agent_message", text, ...(phase === undefined ? {} : { phase }) });

function page(turns: readonly Turn[], items: readonly Item[], hasMoreBefore = false): SessionTurns {
  return { turns, items, has_more_before: hasMoreBefore };
}

/** Reads that answer with `pages` in order, newest first page. */
function pagedReads(pages: readonly SessionTurns[]): { readonly reads: SessionReads; readonly calls: { limit: number; before: number | undefined }[] } {
  const calls: { limit: number; before: number | undefined }[] = [];
  const remaining = [...pages];
  return {
    calls,
    reads: {
      async turns(_session, limit, before) {
        calls.push({ limit, before });
        return remaining.shift();
      },
    },
  };
}

/** A read that returns the newest `limit` turns of `pageValue`, as the store does. */
function readsOf(pageValue: SessionTurns): SessionReads {
  return {
    async turns(_session, limit) {
      const turns = pageValue.turns.slice(Math.max(0, pageValue.turns.length - limit));
      const ids = new Set(turns.map((turn) => turn.id));
      return { turns, items: pageValue.items.filter((item) => ids.has(item.turn)), has_more_before: pageValue.has_more_before };
    },
  };
}

const unreachable: NodeCalls = {
  async call() {
    return { kind: "unreachable" };
  },
};

describe("session/read", () => {
  test("whole turns keep every user text and answer; turns defaults to the newest turn", async () => {
    const turns = [turn("t1", 1), turn("t2", 2)];
    const items = [user("t1", 1, "first ask"), reply("t1", 2, "first reply"), user("t2", 3, "second ask"), reply("t2", 4, "second reply", "final")];
    const reads = readsOf(page(turns, items));

    const newest = await sessionRead({ reads, nodes: unreachable }, DEVICE, { session: "s1" });
    expect(newest).toEqual({ ok: true, value: { result: { session: "s1", turns: [{ id: "t2", user: ["second ask"], replies: ["second reply"] }] } } });

    const both = await sessionRead({ reads, nodes: unreachable }, DEVICE, { session: "s1", turns: 2 });
    expect(both).toMatchObject({
      ok: true,
      value: {
        result: {
          turns: [
            { id: "t1", replies: ["first reply"] },
            { id: "t2", replies: ["second reply"] },
          ],
        },
      },
    });
  });

  test("latest takes the last final answer of the newest answered turn", async () => {
    const items = [user("t1", 1, "ask"), reply("t1", 2, "Let me look", "commentary"), reply("t1", 3, "Done", "final"), reply("t1", 4, "One more note", "commentary")];
    const out = await sessionRead({ reads: readsOf(page([turn("t1", 1)], items)), nodes: unreachable }, DEVICE, { session: "s1", latest: true });
    expect(out).toEqual({ ok: true, value: { result: { session: "s1", turns: [{ id: "t1", user: ["ask"], replies: ["Done"] }] } } });
  });

  test("latest reads the previous turn while the newest one has no answer", async () => {
    const items = [user("t1", 1, "old ask"), reply("t1", 2, "old reply"), user("t2", 3, "running ask")];
    const out = await sessionRead({ reads: readsOf(page([turn("t1", 1), turn("t2", 2)], items)), nodes: unreachable }, DEVICE, { session: "s1", latest: true });
    expect(out).toEqual({ ok: true, value: { result: { session: "s1", turns: [{ id: "t1", user: ["old ask"], replies: ["old reply"] }] } } });
  });

  test("latest pages back until it finds an answered turn", async () => {
    const newest = page([turn("t2", 2)], [user("t2", 3, "running ask")], true);
    const older = page([turn("t1", 1)], [user("t1", 1, "old ask"), reply("t1", 2, "old reply")], false);
    const { reads, calls } = pagedReads([newest, older]);
    const out = await sessionRead({ reads, nodes: unreachable }, DEVICE, { session: "s1", latest: true });
    expect(out).toEqual({ ok: true, value: { result: { session: "s1", turns: [{ id: "t1", user: ["old ask"], replies: ["old reply"] }] } } });
    expect(calls).toEqual([
      { limit: 20, before: undefined },
      { limit: 20, before: 2 },
    ]);
  });

  test("screen is host_unreachable when the node is offline", async () => {
    const out = await sessionRead({ reads: readsOf(page([], [])), nodes: unreachable }, DEVICE, { session: "s1", screen: true });
    expect(out).toEqual({ ok: false, error: "host_unreachable" });
  });

  test("screen is no_terminal when the session has no terminal", async () => {
    const nodes: NodeCalls = {
      async call() {
        return { kind: "error", name: "no_terminal", data: {} };
      },
    };
    const out = await sessionRead({ reads: readsOf(page([], [])), nodes }, DEVICE, { session: "s1", screen: true });
    expect(out).toEqual({ ok: false, error: "no_terminal" });
  });

  test("screen is the node's answer, next to the last reply", async () => {
    const nodes: NodeCalls = {
      async call(device, op, params) {
        expect([device, op, params]).toEqual([DEVICE, "session/screen", { session: "s1" }]);
        return { kind: "ok", result: { cols: 80, rows: 2, lines: ["$ make", "ok"] } };
      },
    };
    const items = [user("t1", 1, "ask"), reply("t1", 2, "done", "final")];
    const out = await sessionRead({ reads: readsOf(page([turn("t1", 1)], items)), nodes }, DEVICE, { session: "s1", latest: true, screen: true });
    expect(out).toEqual({ ok: true, value: { result: { session: "s1", turns: [{ id: "t1", user: ["ask"], replies: ["done"] }], screen: { cols: 80, rows: 2, lines: ["$ make", "ok"] } } } });
  });
});

test("letter status observes cards, exit and archive before the first input event", async () => {
  await using database = await openSchemaDatabase();
  const db = database.db;
  const summary = {
    id: "s",
    agent: { id: "echo", name: "Echo", support: "supported" },
    source: "terminal",
    state: { presence: "live", activity: "waiting", waiting_on: "permission", since: NOW, fresh: true },
    created_at: NOW,
    updated_at: NOW,
    last_activity_at: NOW,
    pending_interactions: 1,
    pending_inputs: 1,
    read_only: false,
  };
  await db.query("insert into abp_summaries (session, archived, last_activity_at, summary) values ('s',false,$1,$2)", [NOW, JSON.stringify(summary)]);
  expect(await readLetter(db, "s", "early", false)).toMatchObject({ value: { result: { wait_state: "waiting", turns: [] } } });
  await db.query("update abp_summaries set summary=$1 where session='s'", [
    JSON.stringify({ ...summary, pending_interactions: 0, state: { presence: "exited", activity: "idle", since: NOW, fresh: true } }),
  ]);
  expect(await readLetter(db, "s", "early", false)).toMatchObject({ value: { result: { wait_state: "exited" } } });
  expect(await readLetter(db, "s", "early", true)).toMatchObject({ value: { result: { wait_state: "archived" } } });
});

test("letter polling decodes only candidates and verifies the exact ID after a text match", async () => {
  await using database = await openSchemaDatabase();
  // Only the connection that made a temporary table sees it.
  await database.db.connection(async (db) => {
    // An invalid non-candidate makes an accidental full JSON scan observable without timing assertions.
    await db.script("create temporary table abp_events (session text, epoch integer, seq bigint, envelope text)");
    const id = 's:one"two';
    const event = (input: string) => JSON.stringify({ event: { type: "input_updated", input: { id: input, state: "queued", parts: [{ type: "text", text: id }] } } });
    await db.query("insert into abp_events values ('s',1,1,$1),('s',1,2,$2),('s',1,3,'irrelevant')", [event(id), event("other")]);
    expect(await readLetter(db, "s", id, false)).toMatchObject({ value: { result: { delivery: { state: "queued" } } } });
    expect(await readLetter(db, "s", "absent", false)).toMatchObject({ value: { result: { turns: [] } } });
  });
});
