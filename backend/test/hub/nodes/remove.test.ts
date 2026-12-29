// `_cove/node/remove` on a real hub: a connected node with a session that waits on an unanswered card, types one
// input and queues another is removed. The node is told and cut off, the session is archived and closed in the hosted
// store the way an exit closes it (card cancelled, the input being typed unknown, the session exited with its queue
// paused), also in what the aggregator serves, and the same request again changes nothing. A connection let in just
// before is told at its hello. A removal the hub stopped in the middle of is finished when it starts again, and a
// closing that fails puts the host back and is only logged.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  type EventEnvelope,
  EventEnvelopeSchema,
  type Interaction,
  InteractionSchema,
  isJsonObject,
  type PendingInput,
  PendingInputSchema,
  type SessionSummary,
  SessionSummarySchema,
} from "@agent-bridge/protocol";

import type { HubApp } from "../../../src/hub/app.js";
import { PostgresAbpStore } from "../../../src/hub/db/abp-store/store.js";
import { closeRemoved } from "../../../src/hub/devices/removal.js";
import { retireNodes } from "../../../src/hub/nodes/retire.js";
import type { SqlDatabase } from "../../../src/platform/db.js";
import { noopLogger } from "../../../src/shared/log.js";
import { agent, ids, now } from "../../contract/fixtures.js";
import { FakeNode } from "../../contract/hub-peers.js";
import { openSchemaDatabase } from "../../db/database.js";
import { startTestApp } from "../support/app.js";

const SESSION = "0190a8f0-0000-7000-b000-000000000001";
/** On the other node, removed by a hub that stopped before it closed the session. */
const LEFT_OPEN = "0190a8f0-0000-7000-b000-000000000002";
const owner = { kind: "client", client: ids.ownerClient, device: ids.personalDevice } as const;
const source = { decoder: "fixture", decoder_version: "1", channel: "transcript" };
const later = "2026-12-10T00:00:00.000Z";

const card: Interaction = InteractionSchema.parse({
  id: "card-1",
  occurrence: "occurrence-1",
  rev: 1,
  turn: "turn-1",
  kind: "permission",
  title: "Run the tests",
  prompt: "Allow bun test?",
  options: [{ id: "allow", label: "Allow", kind: "allow_once" }],
  state: "pending",
  answerable: ["client", "terminal"],
  created_at: now,
  source,
});

const input = (id: string, state: "sending" | "queued"): PendingInput =>
  PendingInputSchema.parse({ id, rev: 1, kind: "prompt", parts: [{ type: "text", text: id }], state, ...(state === "queued" ? { position: 1 } : {}), created_at: now, updated_at: now });

function waiting(id: string, host: string): SessionSummary {
  return SessionSummarySchema.parse({
    id,
    host: { id: host, name: "Fixture node" },
    agent: { id: agent, name: "Fixture agent", support: "supported" },
    source: "terminal",
    title: "Waits on a card",
    state: { presence: "live", activity: "waiting", waiting_on: "permission", turn: "turn-1", since: now, fresh: true },
    created_at: now,
    updated_at: now,
    last_activity_at: now,
    pending_interactions: 1,
    pending_inputs: 2,
    read_only: false,
  });
}

const cleanup = new AsyncDisposableStack();
let db: SqlDatabase;
let app: HubApp;
let node: FakeNode;

/** A running session on `device` as its node shipped it: a card waits, one input is being typed and one is queued. */
async function seedWaitingSession(on: SqlDatabase, id: string, device: string, host: string): Promise<void> {
  const store = new PostgresAbpStore(on);
  await on.query(
    `insert into sessions (id, node_device_id, created_by, opened_at, search_text, created_at, updated_at)
     values ($1, $2, $3::text::jsonb, $4, 'waits on a card', $4, $4)`,
    [id, device, JSON.stringify({ kind: "device", device: ids.personalDevice, client: ids.ownerClient }), now],
  );
  const summary = waiting(id, host);
  const turn = { id: "turn-1", pos: 1, initiator: { kind: "user" }, status: "running", started_at: now } as const;
  const opened = {
    state: summary.state,
    native: { id: `native-${id}`, confidence: "confirmed" },
    run: { id: `run-${id}`, started_at: now, writable: true },
    updated_at: now,
  } as const;
  const events: EventEnvelope["event"][] = [
    { type: "session_updated", patch: opened },
    { type: "turn_started", turn },
    { type: "interaction_opened", interaction: card },
    { type: "input_updated", input: input("input-sending", "sending") },
    { type: "input_updated", input: input("input-queued", "queued") },
  ];
  await store.beginEpoch(id, 1, "fixture@1");
  for (const [i, event] of events.entries()) await store.appendEvent(id, { session: id, epoch: 1, seq: i + 1, event });
  await store.putTurn(id, 1, turn);
  await store.putInteraction(id, 1, card);
  await store.putSummary(summary);
}

/** The hub stopped right after `node/remove`'s transaction for the other node: its session is still open in the store. */
async function removedBeforeTheHubStopped(on: SqlDatabase): Promise<void> {
  await seedWaitingSession(on, LEFT_OPEN, ids.otherDevice, ids.otherHost);
  await on.query("update nodes set removed_at = $2 where device_id = $1", [ids.otherDevice, now]);
  await on.query("update sessions set archived_at = $2 where node_device_id = $1", [ids.otherDevice, now]);
}

async function remove(): Promise<unknown> {
  const { outcome, effects } = await app.gateway.calls.call(owner, "node/remove", { request_id: "remove-linux", device: ids.linuxDevice });
  await app.gateway.applyEffects(effects);
  await app.idle();
  return outcome;
}

async function stored(session: string): Promise<{ readonly archivedAt: unknown; readonly events: EventEnvelope[]; readonly card: Interaction; readonly summary: SessionSummary }> {
  const row = (await db.query("select archived_at from sessions where id = $1", [session])).rows[0];
  const events = (await db.query("select envelope from abp_events where session = $1 order by epoch, seq", [session])).rows.map((r) => EventEnvelopeSchema.parse(JSON.parse(String(r.envelope))));
  const interaction = (await db.query("select interaction from abp_interactions where session = $1 and id = 'card-1'", [session])).rows[0];
  const summary = (await db.query("select summary from abp_summaries where session = $1", [session])).rows[0];
  return {
    archivedAt: row?.archived_at,
    events,
    card: InteractionSchema.parse(JSON.parse(String(interaction?.interaction))),
    summary: SessionSummarySchema.parse(JSON.parse(String(summary?.summary))),
  };
}

/** What a client is served when it opens the session (the aggregator reads it again from the store). */
async function served(session: string): Promise<Record<string, unknown> | undefined> {
  const { answer } = await app.self.dispatch("session/subscribe", { session });
  const reply = await answer;
  const result = reply !== undefined && "result" in reply && isJsonObject(reply.result) ? reply.result : undefined;
  return isJsonObject(result?.snapshot) ? result.snapshot : undefined;
}

/** The events the closing appended after what the node shipped (seq 1–5), as `[seq, type]`. */
function closingEvents(events: readonly EventEnvelope[]): [number, string][] {
  return events.filter((e) => e.seq > 5).map((e) => [e.seq, e.event.type]);
}

beforeAll(async () => {
  const harness = cleanup.use(await openSchemaDatabase());
  db = harness.db;
  app = await startTestApp(db, { prepare: removedBeforeTheHubStopped });
  cleanup.defer(() => app.close());
  await seedWaitingSession(db, SESSION, ids.linuxDevice, ids.linuxHost);
  node = new FakeNode(() => app, ids.linuxDevice, ids.linuxHost);
  await node.setConnected(true);
});

afterAll(() => cleanup.disposeAsync());

describe("node/remove", () => {
  test("a connected node with a session waiting on a card: cut off, the session archived and closed the way an exit closes it", async () => {
    const told = node.waitFor("node_removed");
    expect(await remove()).toEqual({ ok: true, value: { ended_sessions: 1 } });
    expect(await told).toEqual({ type: "node_removed" });
    expect(app.registry.get(ids.linuxDevice)).toBeUndefined();

    const after = await stored(SESSION);
    expect(after.archivedAt).not.toBeNull();
    expect(closingEvents(after.events)).toEqual([
      [6, "interaction_updated"],
      [7, "input_updated"],
      [8, "session_updated"],
    ]);
    expect(after.events.find((e) => e.seq === 7)?.event).toMatchObject({ input: { id: "input-sending", state: "unknown", error: { name: "agent_unreachable" } } });
    expect(after.events.find((e) => e.seq === 8)?.event).toEqual({
      type: "session_updated",
      patch: { state: { presence: "exited", activity: "idle", since: now, fresh: true }, run: null, resumable: true, queue_paused: { reason: "exited" }, updated_at: now },
    });
    expect(after.card).toMatchObject({
      rev: 2,
      state: "cancelled",
      answerable: [],
      resolution: { outcome: "cancelled", cancel_reason: "host_removed", by: { route: "agent" }, default: true, at: now },
    });
    expect(after.summary).toMatchObject({ archived_at: now, pending_interactions: 0, state: { presence: "exited", activity: "idle" } });
    expect(after.summary.state.waiting_on).toBeUndefined();

    const snapshot = await served(SESSION);
    expect(snapshot?.interactions).toEqual([expect.objectContaining({ id: "card-1", state: "cancelled" })]);
    expect(snapshot?.inputs).toEqual(expect.arrayContaining([expect.objectContaining({ id: "input-sending", state: "unknown" }), expect.objectContaining({ id: "input-queued", state: "queued" })]));
    expect(snapshot?.session).toMatchObject({ queue_paused: { reason: "exited" }, resumable: true });
    expect(isJsonObject(snapshot?.session) ? snapshot.session.run : "missing").toBeUndefined();
  });

  test("a node let in before the removal that says hello after it is told it was removed, though its device stays", async () => {
    const late = new FakeNode(() => app, ids.linuxDevice, ids.linuxHost);
    const told = late.waitFor("node_removed");
    await late.setConnected(true);
    expect(await told).toEqual({ type: "node_removed" });
    expect(app.registry.get(ids.linuxDevice)).toBeUndefined();
  });

  test("the same request again answers what the first got and changes nothing", async () => {
    const before = await stored(SESSION);
    expect(await remove()).toEqual({ ok: true, value: { ended_sessions: 1 } });
    expect(await stored(SESSION)).toEqual(before);
  });

  test("a removal the hub stopped in the middle of is finished when it starts: the session is closed and readable", async () => {
    const after = await stored(LEFT_OPEN);
    expect(closingEvents(after.events)).toEqual([
      [6, "interaction_updated"],
      [7, "input_updated"],
      [8, "session_updated"],
    ]);
    expect(after.card).toMatchObject({ state: "cancelled" });
    expect(after.summary).toMatchObject({ archived_at: now, pending_interactions: 0, state: { presence: "exited" } });
    expect((await served(LEFT_OPEN))?.interactions).toEqual([expect.objectContaining({ id: "card-1", state: "cancelled" })]);
  });

  test("a closing that fails is logged and not thrown, and the host is put back behind the aggregator", async () => {
    const steps: string[] = [];
    const logged: string[] = [];
    const store = new PostgresAbpStore(db);
    await seedWaitingSession(db, "0190a8f0-0000-7000-b000-000000000003", ids.linuxDevice, ids.linuxHost);
    const retiring = retireNodes(
      {
        db,
        clock: { now: () => new Date(later) },
        store: {
          readEvents: (session, epoch) => store.readEvents(session, epoch),
          writeBatch: () => Promise.reject(new Error("connection lost")),
          putSummary: () => Promise.reject(new Error("connection lost")),
        },
        log: {
          ...noopLogger,
          error: (event) => {
            logged.push(event);
          },
        },
        cut: async () => {
          steps.push("cut");
        },
        detach: async () => {
          steps.push("detach");
        },
        attach: async (host) => {
          steps.push(`attach ${host}`);
        },
      },
      [ids.linuxDevice],
    );
    expect(await retiring).toBeUndefined();
    expect(steps).toEqual(["cut", "detach", `attach ${ids.linuxHost}`]);
    expect(logged).toEqual(["node_retire_failed"]);
  });
});

describe("closeRemoved", () => {
  const stored = { id: SESSION, epoch: 1, summary: waiting(SESSION, ids.linuxHost) };
  const opened: EventEnvelope = { session: SESSION, epoch: 1, seq: 1, event: { type: "interaction_opened", interaction: card } };

  test.each([true, false])("only queued native rows can resume after removal (has queued row: %s)", (queued) => {
    const rows = [input("promoted", "sending"), ...(queued ? [input("pending", "queued")] : [])];
    const events = rows.map((row, i): EventEnvelope => ({ session: SESSION, epoch: 1, seq: i + 1, event: { type: "input_updated", input: { ...row, native: true } } }));
    const changes = closeRemoved(stored, events, later)!.writes.flatMap((w) => (w.type === "store_event" ? [w.envelope.event] : []));
    expect(changes).toContainEqual(expect.objectContaining({ input: expect.objectContaining({ id: "promoted", state: "unknown", error: expect.objectContaining({ name: "agent_unreachable" }) }) }));
    for (const change of changes) if ("input" in change) expect(change.input).not.toHaveProperty("native");
    if (queued) {
      expect(changes).toContainEqual(expect.objectContaining({ input: expect.objectContaining({ id: "pending", state: "queued", position: 1 }) }));
      expect(changes.at(-1)).toMatchObject({ patch: { queue_paused: { reason: "exited" } } });
    } else expect(changes.at(-1)).not.toHaveProperty("patch.queue_paused");
  });

  test("a session already closed gives nothing, so closing again writes nothing", () => {
    const first = closeRemoved(stored, [opened], later);
    expect(first?.writes.map((w) => (w.type === "store_event" ? w.envelope.event.type : w.type))).toEqual(["interaction_updated", "store_interaction", "session_updated"]);
    const summary = first?.summary;
    expect(summary).toBeDefined();
    const written = (first?.writes ?? []).flatMap((w) => (w.type === "store_event" ? [w.envelope] : []));
    expect(closeRemoved({ ...stored, summary }, [opened, ...written], later)).toBeUndefined();
  });

  test("removing the host clears a startup warning from both the session and its summary", () => {
    const state = { presence: "live", activity: "unknown", since: now, fresh: true, startup_blocked: true } as const;
    const summary = { ...stored.summary, state, pending_interactions: 0 };
    const event: EventEnvelope = { session: SESSION, epoch: 1, seq: 1, event: { type: "session_updated", patch: { state } } };
    const closing = closeRemoved({ ...stored, summary }, [event], later);
    expect(closing?.summary?.state).toEqual({ presence: "exited", activity: "idle", since: later, fresh: true });
    expect(closing?.writes[0]).toMatchObject({ envelope: { event: { patch: { state: closing?.summary?.state } } } });
  });

  test("a session that had exited keeps its state: only the archive is added", () => {
    const exited = { presence: "exited", activity: "idle", since: now, fresh: true, error: { name: "usage_limit", message: "limit reached" } } as const;
    const summary = SessionSummarySchema.parse({ ...waiting(SESSION, ids.linuxHost), state: exited, pending_interactions: 0 });
    const ended: EventEnvelope = { session: SESSION, epoch: 1, seq: 1, event: { type: "session_updated", patch: { state: exited } } };
    const closing = closeRemoved({ ...stored, summary }, [ended], later);
    expect(closing?.writes).toEqual([]);
    expect(closing?.summary).toEqual({ ...summary, archived_at: later });
  });

  test("a session with no epoch yet only gets its summary closed", () => {
    const closing = closeRemoved({ ...stored, epoch: 0 }, [], later);
    expect(closing?.writes).toEqual([]);
    expect(closing?.summary?.state).toEqual({ presence: "exited", activity: "idle", since: later, fresh: true });
  });
});
