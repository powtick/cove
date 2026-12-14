import { expect, test } from "bun:test";
import type { SessionSummary } from "@agent-bridge/protocol";

import { compareSummaries, inScope, neverOpened, unionCapabilities, unreachableSummary } from "../src/index.js";

const summary = (id: string, at: string, extra: Partial<SessionSummary> = {}): SessionSummary =>
  ({
    id,
    agent: { id: "echo", name: "Echo", support: "supported" },
    source: "terminal",
    state: { presence: "live", activity: "waiting", waiting_on: "permission", since: "2026-01-01T00:00:00.000Z", fresh: true, evidence: "hook" },
    pending_interactions: 1,
    pending_inputs: 0,
    read_only: false,
    created_at: at,
    updated_at: at,
    last_activity_at: at,
    ...extra,
  }) as SessionSummary;

test("summaries sort newest activity first, then by id, as a bridge's summary table pages them", () => {
  const rows = [summary("a", "2026-01-01T00:00:01.000Z"), summary("c", "2026-01-01T00:00:02.000Z"), summary("b", "2026-01-01T00:00:01.000Z")];
  expect(rows.sort(compareSummaries).map((s) => s.id)).toEqual(["c", "b", "a"]);
});

test("an unreachable host's session says nothing can be told, since it went away", () => {
  const away = unreachableSummary(summary("a", "2026-01-01T00:00:00.000Z"), "2026-01-01T00:05:00.000Z");
  expect(away.state).toEqual({ presence: "unknown", activity: "unknown", since: "2026-01-01T00:05:00.000Z", fresh: false, evidence: "hook" });
});

test("a mirror's scope leaves out what the host never opened, unless asked: imported, never read, not running", () => {
  const now = Date.parse("2026-01-01T01:00:00.000Z");
  const imported = summary("a", "2026-01-01T00:59:00.000Z", { origin: { kind: "imported" }, state: { presence: "detached", activity: "unknown", since: "2026-01-01T00:59:00.000Z", fresh: false } });
  const opened = { ...imported, last_turn: { status: "completed" as const } };
  const resumed = { ...imported, state: { ...imported.state, presence: "starting" as const } };
  expect([neverOpened(imported), neverOpened(opened), neverOpened(resumed)]).toEqual([true, false, false]);
  expect([inScope(imported, {}, now), inScope(imported, { unopened: true }, now), inScope(opened, {}, now)]).toEqual([false, true, true]);
});

test("a mirror's scope: not archived by default; archived when asked; only recent ones when limited", () => {
  const now = Date.parse("2026-01-01T01:00:00.000Z");
  const archived = summary("a", "2026-01-01T00:59:00.000Z", { archived_at: "2026-01-01T00:59:30.000Z" });
  const old = summary("b", "2026-01-01T00:00:00.000Z");
  expect([inScope(archived, {}, now), inScope(archived, { archived: true }, now)]).toEqual([false, true]);
  expect([inScope(old, {}, now), inScope(old, { activeWithinMs: 30 * 60_000 }, now)]).toEqual([true, false]);
});

test("bridge capabilities: the union of the hosts', parameters merged, plus bridge.sessions@1 and bridge.hosts@1", () => {
  const union = unionCapabilities([
    { "bridge.lifecycle@1": { agents: [{ id: "echo", version: "1" }] }, "bridge.import@1": { agents: ["echo"] } },
    { "bridge.lifecycle@1": { agents: [{ id: "echo", version: "2" }, { id: "shell" }] }, "bridge.import@1": { agents: ["codex"] } },
  ]);
  expect(union).toEqual({
    "bridge.sessions@1": {},
    "bridge.lifecycle@1": { agents: [{ id: "echo", version: "1" }, { id: "shell" }] },
    "bridge.import@1": { agents: ["echo", "codex"] },
    "bridge.hosts@1": {},
  });
});
