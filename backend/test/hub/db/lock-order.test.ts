import { expect, test } from "bun:test";

import { followsLockOrder } from "../../../src/hub/db/lock-order.js";

test("the transactions of B3 and B5 follow the lock order (tables.md §4)", () => {
  expect(followsLockOrder(["devices", "clients", "credentials", "audit_log"])).toBe(true);
  expect(followsLockOrder(["devices", "nodes", "credentials", "one_time_tokens", "audit_log"])).toBe(true);
  expect(followsLockOrder(["devices", "nodes", "clients", "credentials", "push_registrations", "audit_log", "devices"])).toBe(false);
  expect(followsLockOrder(["clients", "devices"])).toBe(false);
});

test("a topic launch and a report continuation follow lock order", () => {
  expect(followsLockOrder(["session_topics", "topic_homes", "sessions", "delegations", "jobs"])).toBe(true);
  expect(followsLockOrder(["turn_reports", "delegations", "jobs"])).toBe(true);
  expect(followsLockOrder(["session_topics", "sessions", "session_topics"])).toBe(false);
});

test("a service switch updates the session before inserting the receipt", () => {
  expect(followsLockOrder(["sessions", "session_switches"])).toBe(true);
  expect(followsLockOrder(["session_switches", "sessions"])).toBe(false);
});
