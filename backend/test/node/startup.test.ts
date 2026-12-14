import { expect, test } from "bun:test";
import type { SessionSummary } from "@agent-bridge/protocol";

import { startupDecision } from "../../src/node/terminal/startup.js";
import { now } from "../contract/fixtures.js";

const live: SessionSummary = {
  id: "session",
  agent: { id: "echo", name: "Echo", support: "supported" },
  source: "terminal",
  state: { presence: "live", activity: "idle", since: now, fresh: true },
  created_at: now,
  updated_at: now,
  last_activity_at: now,
  pending_inputs: 0,
  pending_interactions: 0,
  read_only: false,
};

const absent = new Set<string>();
const present = new Set([live.id]);
const cases = [
  { name: "already opened by the Bridge", changes: {}, inventory: absent, opened: true, decision: "keep" },
  { name: "already archived", changes: { archived_at: now }, inventory: absent, decision: "keep" },
  { name: "not a terminal session", changes: { source: "sdk" }, inventory: absent, decision: "keep" },
  { name: "already exited", changes: { state: { ...live.state, presence: "exited" } }, inventory: absent, decision: "keep" },
  { name: "detached", changes: { state: { ...live.state, presence: "detached" } }, inventory: absent, decision: "keep" },
  { name: "presence unknown", changes: { state: { ...live.state, presence: "unknown" } }, inventory: absent, decision: "keep" },
  { name: "still in the inventory", changes: {}, inventory: present, decision: "keep" },
  { name: "live but absent from the confirmed inventory", changes: {}, inventory: absent, decision: "close" },
  { name: "starting but absent from the confirmed inventory", changes: { state: { ...live.state, presence: "starting" } }, inventory: absent, decision: "close" },
] as const satisfies readonly { name: string; changes: Partial<SessionSummary>; inventory: ReadonlySet<string>; opened?: boolean; decision: "keep" | "close" }[];

test.each(cases)("startup keeps or closes a session that is $name", (entry) => {
  expect(startupDecision({ ...live, ...entry.changes }, entry.inventory, "opened" in entry && entry.opened)).toBe(entry.decision);
});
