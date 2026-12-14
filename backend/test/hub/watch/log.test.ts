// The change log numbers per topic and key, and tells a client to read the list again when what it missed is gone
// (api.md §4.1). One domain, one user: each stream has one run of numbers.

import { expect, test } from "bun:test";

import { ChangeLog, type Cursor } from "../../../src/hub/watch/log.js";

function log(limit?: number): ChangeLog {
  return new ChangeLog(limit === undefined ? { epoch: 7 } : { epoch: 7, limit });
}

test("each topic and each key gets its own sequence", () => {
  const changes = log();
  expect(changes.cursor("sessions")).toEqual({ epoch: 7, seq: 0 });

  const first = changes.record({ topic: "sessions", upserts: [{ id: "s1" }] });
  expect(first.cursor).toEqual({ epoch: 7, seq: 1 });
  expect(changes.record({ topic: "sessions", removes: ["s1"] }).cursor.seq).toBe(2);
  expect(changes.cursor("sessions").seq).toBe(2);
  expect(changes.cursor("devices").seq).toBe(0);
  expect(changes.record({ topic: "task_runs", key: "t1", upserts: [{ id: "r1" }] }).cursor.seq).toBe(1);
  expect(changes.record({ topic: "task_runs", key: "t2", upserts: [{ id: "r2" }] }).cursor.seq).toBe(1);
  expect(changes.cursor("task_runs", "t1").seq).toBe(1);
});

test("resubscribing with the last cursor replays what was missed, with no gaps or duplicates", () => {
  const changes = log();
  const start = changes.cursor("sessions");
  changes.record({ topic: "sessions", upserts: [{ id: "s1" }] });
  changes.record({ topic: "devices", upserts: [{ id: "d1" }] });
  changes.record({ topic: "sessions", upserts: [{ id: "s2" }] });

  const resumed = changes.resume("sessions", undefined, start);
  expect(resumed.reset).toBe(false);
  expect(resumed.cursor).toEqual({ epoch: 7, seq: 2 });
  expect(resumed.changes.map((change) => change.cursor.seq)).toEqual([1, 2]);
  expect(resumed.changes.flatMap((change) => change.upserts ?? [])).toEqual([{ id: "s1" }, { id: "s2" }]);

  const current = changes.resume("sessions", undefined, resumed.cursor);
  expect(current).toEqual({ cursor: { epoch: 7, seq: 2 }, reset: false, changes: [] });
});

test("subscribing without a cursor starts now and replays no history", () => {
  const changes = log();
  changes.record({ topic: "sessions", upserts: [{ id: "s1" }] });
  expect(changes.resume("sessions", undefined, undefined)).toEqual({ cursor: { epoch: 7, seq: 1 }, reset: false, changes: [] });
});

test("after a hub restart (wrong epoch) or with a cursor newer than the hub: reset", () => {
  const changes = log();
  changes.record({ topic: "sessions", upserts: [{ id: "s1" }] });
  const old: Cursor = { epoch: 6, seq: 1 };
  expect(changes.resume("sessions", undefined, old)).toEqual({ cursor: { epoch: 7, seq: 1 }, reset: true, changes: [] });
  expect(changes.resume("sessions", undefined, { epoch: 7, seq: 5 }).reset).toBe(true);
});

test("what was missed has been evicted from memory: reset, and the client pages through the list again", () => {
  const changes = log(2);
  const start = changes.cursor("sessions");
  for (const id of ["s1", "s2", "s3"]) changes.record({ topic: "sessions", upserts: [{ id }] });
  expect(changes.resume("sessions", undefined, start).reset).toBe(true);
  // What is still kept replays as usual.
  const resumed = changes.resume("sessions", undefined, { epoch: 7, seq: 1 });
  expect(resumed.reset).toBe(false);
  expect(resumed.changes.map((change) => change.cursor.seq)).toEqual([2, 3]);
});

test("different keys of the same topic resubscribe independently", () => {
  const changes = log();
  const start = changes.cursor("task_runs", "t1");
  changes.record({ topic: "task_runs", key: "t2", upserts: [{ id: "r2" }] });
  expect(changes.resume("task_runs", "t1", start).changes).toEqual([]);
  changes.record({ topic: "task_runs", key: "t1", upserts: [{ id: "r1" }] });
  const resumed = changes.resume("task_runs", "t1", start);
  expect(resumed.changes.map((change) => change.key)).toEqual(["t1"]);
  expect(resumed.cursor.seq).toBe(1);
});
