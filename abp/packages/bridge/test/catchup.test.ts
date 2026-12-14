/**
 * A subscription's catch-up on its own, with the reads and answers of a
 * fake engine: snapshots at once or after a read, replays from memory or
 * after a read, live events held meanwhile, reads that no longer count,
 * and the ways a replay turns into a snapshot.
 */
import { describe, expect, test } from "bun:test";
import type { Cursor, EventEnvelope, KnownEvent, ResetReason } from "@agent-bridge/protocol";

import { CatchUp, type CatchUpIo, type SnapshotPlan } from "../src/catchup.js";
import type { TurnPage } from "../src/types.js";

interface Plan extends SnapshotPlan {
  readonly name: string;
}

const envelope = (seq: number, epoch = 1): EventEnvelope =>
  ({ session: "s1", epoch, seq, at: "2026-01-01T00:00:00Z", event: { type: "filtered", event_type: "item_added" } }) as unknown as EventEnvelope;
const PAGE: TurnPage = { turns: [], items: [], interactions: [], has_more_before: false };

/** A timeline at `seq` that keeps the events from `oldest` in memory, and a log of what the catch-up did. */
function rig(options: { seq: number; oldest?: number; turns?: number; filtered?: boolean; olderTurns?: boolean; lost?: number }) {
  const log: string[] = [];
  let nextRequest = 1;
  const tl = {
    epoch: 1,
    seq: options.seq,
    get cursor(): Cursor {
      return { epoch: this.epoch, seq: this.seq };
    },
    recent: [] as EventEnvelope[],
    turns: { size: options.turns ?? 1 },
    known: (e: EventEnvelope): KnownEvent | undefined => ({ type: `known ${e.seq}` }) as unknown as KnownEvent,
  };
  for (let seq = options.oldest ?? options.seq + 1; seq <= options.seq; seq++) tl.recent.push(envelope(seq));
  /** A live event: the timeline moves on. */
  const append = (seq: number) => {
    tl.seq = seq;
    tl.recent.push(envelope(seq));
  };
  const io: CatchUpIo<Plan> = {
    tl,
    get olderTurns() {
      return options.olderTurns ?? false;
    },
    filtered: options.filtered ?? false,
    ...(options.lost === undefined ? {} : { lost: (seq: number) => options.lost! > seq }),
    plan: (reset: ResetReason | undefined, like?: Plan) => {
      log.push(`plan ${reset ?? "-"}${like ? ` like ${like.name}` : ""}`);
      return { name: like ? `${like.name}'` : "default", cursor: tl.cursor, tail: like?.tail ?? 20, ...(reset ? { reset } : {}) };
    },
    readTurns: (plan) => {
      const request = `r${nextRequest++}`;
      log.push(`read turns ${plan.tail} (${request})`);
      return request;
    },
    readEvents: (from, to) => {
      const request = `r${nextRequest++}`;
      log.push(`read events ${from}..${to} (${request})`);
      return request;
    },
    snapshot: (page, plan, emptyBefore) =>
      log.push(
        `snapshot ${plan.name} at ${plan.cursor.seq}${plan.reset ? ` ${plan.reset}` : ""}${emptyBefore === undefined ? "" : ` empty below ${emptyBefore}`}${page.has_more_before ? " more" : ""}`,
      ),
    replay: (after) => log.push(`replay after ${after.seq}`),
    event: (e, known) => log.push(`event ${e.seq}${known ? " parsed" : ""}`),
    synced: () => log.push("synced"),
  };
  const plan = (name: string, tail = 20, reset?: ResetReason): Plan => ({ name, cursor: tl.cursor, tail, ...(reset ? { reset } : {}) });
  return { tl, io, log, append, plan, catchUp: new CatchUp<Plan>() };
}

test.each(["snapshot", "replay"] as const)("a pending %s reads the new epoch after a rewind", (mode) => {
  const { tl, io, log, plan, catchUp } = rig({ seq: 7, oldest: 5 });
  if (mode === "snapshot") catchUp.snapshot(io, plan("p", 4));
  else catchUp.replay(io, { epoch: 1, seq: 2 });
  tl.epoch = 2;
  tl.seq = 1;
  tl.recent.length = 0;
  if (mode === "snapshot") catchUp.turnsRead(io, "r1", PAGE);
  else catchUp.eventsRead(io, "r1", [envelope(3), envelope(4)]);
  expect(catchUp.awaits("r2")).toBe(true);
  catchUp.turnsRead(io, "r2", PAGE);
  expect(log.at(-1)).toBe(mode === "snapshot" ? "snapshot p' at 1 epoch_changed" : "snapshot default at 1 epoch_changed");
});

describe("snapshots", () => {
  test("a window without turns is answered at once: an empty page, older turns below the latest event", () => {
    for (const [turns, tail] of [
      [0, 20],
      [3, 0],
    ] as const) {
      const { io, log, plan, catchUp } = rig({ seq: 7, oldest: 5, turns, olderTurns: true });
      catchUp.snapshot(io, plan("p", tail));
      expect(log).toEqual(["snapshot p at 7 empty below 8 more"]);
      expect(catchUp.waiting).toBe(false);
    }
  });

  test("turns are read first; live events wait meanwhile, then follow the snapshot, in order", () => {
    const { io, log, append, plan, catchUp } = rig({ seq: 7, oldest: 5 });
    catchUp.snapshot(io, plan("p"));
    expect(log).toEqual(["read turns 20 (r1)"]);
    expect(catchUp.waiting).toBe(true);
    expect(catchUp.awaits("r1")).toBe(true);
    append(8);
    append(9);
    catchUp.turnsRead(io, "r1", PAGE);
    expect(log.slice(1)).toEqual(["snapshot p at 7", "event 8 parsed", "event 9 parsed"]);
    expect(catchUp.waiting).toBe(false);
  });

  test("a read that no longer counts is ignored: another request, a replay's, or after the catch-up ended", () => {
    const { io, log, plan, catchUp } = rig({ seq: 7 });
    catchUp.snapshot(io, plan("p"));
    catchUp.turnsRead(io, "r9", PAGE);
    catchUp.eventsRead(io, "r1", []);
    expect(catchUp.waiting).toBe(true);
    catchUp.end();
    catchUp.turnsRead(io, "r1", PAGE);
    expect(log).toEqual(["read turns 20 (r1)"]);
  });

  test("an event after its cursor lost while the turns were read: the snapshot is taken again, like the first, past the hole", () => {
    const { io, log, append, plan, catchUp } = rig({ seq: 7, lost: 8 });
    catchUp.snapshot(io, plan("p", 5, "gap"));
    append(8);
    append(9);
    catchUp.turnsRead(io, "r1", PAGE);
    expect(log).toEqual(["read turns 5 (r1)", "plan gap like p", "read turns 5 (r2)"]);
    // The first read no longer counts.
    catchUp.turnsRead(io, "r1", PAGE);
    catchUp.turnsRead(io, "r2", PAGE);
    expect(log.slice(3)).toEqual(["snapshot p' at 9 gap"]);
  });

  test("a new epoch and its loss watermark replace the old snapshot", () => {
    const { io, log, plan, catchUp } = rig({ seq: 7, lost: 5 });
    catchUp.snapshot(io, { ...plan("p"), cursor: { epoch: 0, seq: 3 } });
    catchUp.turnsRead(io, "r1", PAGE);
    catchUp.turnsRead(io, "r2", PAGE);
    expect(log).toEqual(["read turns 20 (r1)", "plan epoch_changed like p", "read turns 20 (r2)", "snapshot p' at 7 epoch_changed"]);
  });
});

describe("replays", () => {
  test("from memory: the replay, the events after the cursor, then synced, at once", () => {
    const { io, log, catchUp } = rig({ seq: 9, oldest: 5 });
    catchUp.replay(io, { epoch: 1, seq: 4 });
    expect(log).toEqual(["replay after 4", "event 5 parsed", "event 6 parsed", "event 7 parsed", "event 8 parsed", "event 9 parsed", "synced"]);
    expect(catchUp.waiting).toBe(false);
  });

  test("older than memory: the missed events are read; live ones wait, then everything follows in order, then synced", () => {
    const { io, log, append, catchUp } = rig({ seq: 9, oldest: 7 });
    catchUp.replay(io, { epoch: 1, seq: 3 });
    expect(log).toEqual(["read events 4..6 (r1)"]);
    expect(catchUp.waiting).toBe(true);
    append(10);
    catchUp.eventsRead(io, "r1", [envelope(4), envelope(5), envelope(6)]);
    // Read back from the store: not parsed without a filter.
    expect(log.slice(1)).toEqual(["replay after 3", "event 4", "event 5", "event 6", "event 7 parsed", "event 8 parsed", "event 9 parsed", "event 10 parsed", "synced"]);
    expect(catchUp.waiting).toBe(false);
  });

  test("with a filter, events read back from the store are parsed for it", () => {
    const { io, log, catchUp } = rig({ seq: 6, oldest: 6, filtered: true });
    catchUp.replay(io, { epoch: 1, seq: 4 });
    catchUp.eventsRead(io, "r1", [envelope(5)]);
    expect(log).toContain("event 5 parsed");
  });

  test("a store that has not got them all: a snapshot instead, with the default window", () => {
    for (const events of [[envelope(4), envelope(6)], [envelope(4), envelope(5)], [envelope(5, 2), envelope(6)], []]) {
      const { io, log, catchUp } = rig({ seq: 9, oldest: 7 });
      catchUp.replay(io, { epoch: 1, seq: 3 });
      catchUp.eventsRead(io, "r1", events);
      expect(log.slice(1)).toEqual(["plan cursor_expired", "read turns 20 (r2)"]);
      expect(catchUp.awaits("r2")).toBe(true);
    }
  });

  test("an event after the client's cursor lost while it was read: a snapshot instead, reset with gap", () => {
    const { io, log, catchUp } = rig({ seq: 9, oldest: 7, lost: 5 });
    catchUp.replay(io, { epoch: 1, seq: 3 });
    catchUp.eventsRead(io, "r1", [envelope(4), envelope(5), envelope(6)]);
    expect(log.slice(1)).toEqual(["plan gap", "read turns 20 (r2)"]);
  });

  test("a snapshot instead of a replay is answered at once when its window holds no turn", () => {
    const { io, log, catchUp } = rig({ seq: 9, oldest: 7, turns: 0 });
    catchUp.replay(io, { epoch: 1, seq: 3 });
    catchUp.eventsRead(io, "r1", []);
    expect(log.slice(1)).toEqual(["plan cursor_expired", "snapshot default at 9 cursor_expired empty below 10"]);
    expect(catchUp.waiting).toBe(false);
  });
});

describe("reads that fail", () => {
  test("the read it waits for: it stops waiting; any other: nothing changes", () => {
    const { io, catchUp } = rig({ seq: 9, oldest: 7 });
    catchUp.replay(io, { epoch: 1, seq: 3 });
    expect(catchUp.failed("r9")).toBe(false);
    expect(catchUp.waiting).toBe(true);
    expect(catchUp.failed("r1")).toBe(true);
    expect(catchUp.waiting).toBe(false);
    expect(catchUp.failed("r1")).toBe(false);
  });
});
