// Tests for M2b B6 hub handlers on a real Postgres (PGlite): `agent/install` & `agent/login`
// (`purpose = 'agent_setup'`, excluded from list/archive/push, `login_hint` routing to originating connection)
// The next-message switch is exercised with the real Bridge and NodeRuntime in the B6 acceptance suite.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { SessionSummarySchema } from "@agent-bridge/protocol";

import { PostgresAbpStore } from "../../../src/hub/db/abp-store/store.js";
import { insertDevice } from "../../../src/hub/db/repos/devices.js";
import { insertNode } from "../../../src/hub/db/repos/nodes.js";
import { sessionPurpose } from "../../../src/hub/db/repos/session-location.js";
import { archiveSession } from "../../../src/hub/db/repos/session-writes.js";
import { listedSession, listSessions, sessionFacts } from "../../../src/hub/db/repos/sessions.js";
import { AgentSetupRegistry, agentInstall, agentLogin, type LoginHintPayload } from "../../../src/hub/handlers/agent-setup.js";
import type { NodeAnswer } from "../../../src/hub/handlers/context.js";
import type { SqlDatabase } from "../../../src/platform/db.js";
import { openSchemaDatabase, type TestDatabase } from "../../db/database.js";

const NOW = new Date("2026-12-07T12:00:00.000Z");
const OPENED = NOW.toISOString();
const clock = { now: () => NOW };
const actor = { kind: "device" as const, device: "d1", client: "c1" };

let harness: TestDatabase;
let db: SqlDatabase;

function fakeSummary(id: string) {
  return SessionSummarySchema.parse({
    id,
    agent: { id: "claude-code", name: "Claude Code", support: "supported" },
    source: "terminal",
    state: { presence: "live", activity: "idle", since: OPENED, fresh: true },
    created_at: OPENED,
    updated_at: OPENED,
    last_activity_at: OPENED,
    pending_interactions: 0,
    pending_inputs: 0,
    read_only: false,
  });
}

beforeAll(async () => {
  harness = await openSchemaDatabase();
  db = harness.db;
  await insertDevice(db, { id: "d1", name: "Mac", hardware_id: "hw-1", platform: "macos" }, NOW);
  await insertNode(db, { device_id: "d1", host_id: "h1", version: "0.1.0", protocol: 1, install: "direct" }, NOW);
});

afterAll(async () => {
  await harness.close();
});

describe("hub/handlers/agent-setup", () => {
  test("translates agent/install & agent/login to agent/setup, inserts purpose=agent_setup in gateway tx, excludes from list/archive/push, and routes login_hint", async () => {
    const hints: { conn: string; payload: LoginHintPayload }[] = [];
    const setups = new AgentSetupRegistry((conn, payload) => hints.push({ conn, payload }));
    const nodeCalls: { device: string; op: string; params: unknown }[] = [];
    let gatewayTxUsed = 0;

    const deps = {
      db,
      clock,
      agentSetups: setups,
      newId: () => (nodeCalls.length < 2 ? "s-setup-install" : "s-setup-login"),
      commit: <T>(work: Parameters<SqlDatabase["transaction"]>[0]): Promise<T> => {
        gatewayTxUsed += 1;
        return db.transaction(work) as Promise<T>;
      },
      nodes: {
        async call(device: string, op: string, params: unknown): Promise<NodeAnswer> {
          nodeCalls.push({ device, op, params });
          const p = typeof params === "object" && params !== null && !Array.isArray(params) ? (params as Record<string, unknown>) : {};
          if (p.agent === "agy" && p.kind === "install") return { kind: "error", name: "not_installable", data: { name: "not_installable", retryable: false } };
          const session = String(p.session);
          if (p.kind === "login") setups.onNodeLoginHint(device, { session, kind: "url", url: "https://auth.example/early" });
          return { kind: "ok", result: { session } };
        },
      },
    };

    // Unknown device returns not_found before calling node.
    expect(await agentInstall(deps, { actor, connection: { id: "conn-1", isOpen: () => true } }, { request_id: "r0", device: "d-missing", agent: "claude-code" })).toEqual({
      ok: false,
      error: "not_found",
    });

    // Node error (`not_installable`) passes through cleanly.
    expect(await agentInstall(deps, { actor, connection: { id: "conn-1", isOpen: () => true } }, { request_id: "r1", device: "d1", agent: "agy" })).toEqual({
      ok: false,
      error: "not_installable",
    });

    // `agent/install` and `agent/login` register `purpose = 'agent_setup'` inside gateway tx with NO `effects.sessions`.
    const inst = await agentInstall(deps, { actor, connection: { id: "conn-1", isOpen: () => true } }, { request_id: "r2", device: "d1", agent: "claude-code" });
    expect(inst).toEqual({ ok: true, value: { result: { session: "s-setup-install" } } });
    const login = await agentLogin(deps, { actor, connection: { id: "conn-2", isOpen: () => true } }, { request_id: "r3", device: "d1", agent: "claude-code" });
    expect(login).toEqual({ ok: true, value: { result: { session: "s-setup-login" }, effects: { agent_setup: "s-setup-login" } } });
    expect(gatewayTxUsed).toBe(2);
    expect(nodeCalls.slice(-2)).toEqual([
      { device: "d1", op: "agent/setup", params: { kind: "install", agent: "claude-code", session: "s-setup-install" } },
      { device: "d1", op: "agent/setup", params: { kind: "login", agent: "claude-code", session: "s-setup-login" } },
    ]);

    // Verify `purpose = 'agent_setup'`, `sessionFacts` works (for `terminal/attach`), but list & archive ignore it!
    await new PostgresAbpStore(db).putSummary(fakeSummary("s-setup-login"));
    expect(await sessionPurpose(db, "s-setup-login")).toBe("agent_setup");
    expect((await sessionFacts(db, "s-setup-login"))?.id).toBe("s-setup-login");
    expect(await listedSession(db, "s-setup-login")).toBeUndefined();
    expect((await listSessions(db, { archived: false, limit: 50 })).some((s) => s.id === "s-setup-login")).toBe(false);
    expect(await archiveSession(db, "s-setup-login", NOW)).toBeUndefined();

    expect(hints).toEqual([]);
    setups.ready("s-setup-login");
    expect(hints.splice(0)).toEqual([{ conn: "conn-2", payload: { session: "s-setup-login", kind: "url", url: "https://auth.example/early" } }]);
    // `login_hint` routes ONLY to originating connection (`conn-2`), ignoring wrong device or closed connection.
    expect(setups.onNodeLoginHint("d-other", { session: "s-setup-login", kind: "url", url: "https://example.test" })).toBe(false);
    expect(setups.onNodeLoginHint("d1", { session: "s-setup-login", kind: "device_code", url: "https://auth.example", code: "ABCD-1234" })).toBe(true);
    expect(hints).toEqual([{ conn: "conn-2", payload: { session: "s-setup-login", kind: "device_code", url: "https://auth.example", code: "ABCD-1234" } }]);

    setups.onConnectionClosed("conn-2");
    expect(setups.onNodeLoginHint("d1", { session: "s-setup-login", kind: "url", url: "https://auth.example" })).toBe(false);
  });
});
