// The gateway's decision for every ABP method and for `_cove/*`: the handshake, the policy table, the one
// authorization step and the stamps (api.md §2, §1.2, §1.5, §3.1). One domain, one user: every authenticated
// caller reaches every session.

import { expect, test } from "bun:test";
import { METHOD_CATEGORIES } from "@agent-bridge/protocol";

import { admits, decideAbp, decideOp, decideTerminalInput, type Principal } from "../../../src/hub/gateway/policy/index.js";
import { COVE_EXT, stampExt } from "../../../src/hub/stamp.js";
import { ABP_POLICY, type AbpMethod, OPS, type OpName, opMethod } from "../../../src/ops/index.js";

const OWNER = "client-owner";
const SESSION = "session-1";
const DEVICE = "device-1";
// Namespaces are written as computed keys: a leading underscore is not a name the linter takes in a literal.
const FIXTURE_EXT = "_fixture";

const client: Principal = { kind: "client", client: OWNER, device: "device-phone" };
const agent: Principal = { kind: "agent", session: SESSION, device: DEVICE };
const person: Principal = { kind: "person", device: DEVICE };
const task: Principal = { kind: "task", task: "task-1", run: "run-1" };

test("before the handshake only initialize is recognized; afterwards only _cove/hello and ping", () => {
  expect(admits("fresh", "initialize")).toBe(true);
  expect(admits("fresh", opMethod("hello"))).toBe(false);
  expect(admits("fresh", "session/prompt")).toBe(false);
  expect(admits("initialized", opMethod("hello"))).toBe(true);
  expect(admits("initialized", "ping")).toBe(true);
  expect(admits("initialized", opMethod("domain/get"))).toBe(false);
  expect(admits("ready", opMethod("domain/get"))).toBe(true);

  expect(decideAbp({ method: "session/prompt", stage: "fresh", principal: client })).toMatchObject({ kind: "refuse", error: "not_initialized" });
  expect(decideOp({ op: "domain/get", stage: "initialized", principal: client })).toMatchObject({ kind: "refuse", error: "not_initialized" });
});

test("every ABP method follows the policy table: rejected with a category, answered by the gateway, or passed with stamps", () => {
  for (const [method, policy] of Object.entries(ABP_POLICY)) {
    const decision = decideAbp({ method, stage: method === "initialize" ? "initialized" : "ready", principal: client });
    const category = METHOD_CATEGORIES[method as AbpMethod];
    if (policy.kind === "reject") expect(decision).toMatchObject({ kind: "refuse", error: "forbidden", category });
    else if (policy.kind === "gateway") expect(decision.kind).toBe("hub");
    else expect(decision).toEqual({ kind: "pass", stamps: policy.stamps, category });
  }
});

test("an unknown method answers unknown and is never treated as a pass", () => {
  expect(decideAbp({ method: "sessions/teleport", stage: "ready", principal: client })).toEqual({ kind: "unknown" });
});

test("every session is visible: client and CLI writes to any session are allowed", () => {
  expect(decideAbp({ method: "session/prompt", stage: "ready", principal: client }).kind).toBe("pass");
  expect(decideAbp({ method: "session/prompt", stage: "ready", principal: person }).kind).toBe("pass");
});

test("an ext patch with _cove in session/set_meta answers forbidden rather than dropping it", () => {
  const ext = { [COVE_EXT]: { injected: true } };
  expect(decideAbp({ method: "session/set_meta", stage: "ready", principal: client, ext })).toMatchObject({ kind: "refuse", error: "forbidden" });
  expect(decideAbp({ method: "session/set_meta", stage: "ready", principal: client, ext: { [FIXTURE_EXT]: { kept: true } } }).kind).toBe("pass");
  // Other methods have their `_cove` dropped instead (see the stamping test).
  expect(decideAbp({ method: "session/prompt", stage: "ready", principal: client, ext }).kind).toBe("pass");
});

test("terminal input frames go through the same step as terminal.write", () => {
  expect(decideTerminalInput("ready")).toEqual({ kind: "pass", stamps: [], category: "terminal.write" });
  expect(decideTerminalInput("initialized")).toMatchObject({ kind: "refuse", error: "not_initialized" });
});

test("a CLI agent and the device owner are authorized alike for every CLI operation", () => {
  for (const op of Object.keys(OPS) as OpName[]) {
    if (!OPS[op].callers.includes("cli")) continue;
    const owner = decideOp({ op, stage: "ready", principal: person });
    expect(decideOp({ op, stage: "ready", principal: agent }), op).toEqual(owner);
    expect(owner.kind, op).toBe("hub");
  }
});

test.each(["backup/run", "provider/create"] as const)("%s admits the app and CLI but excludes scheduled tasks", (op) => {
  for (const principal of [client, person, agent]) expect(decideOp({ op, stage: "ready", principal }).kind).toBe("hub");
  expect(decideOp({ op, stage: "ready", principal: task })).toMatchObject({ kind: "refuse", error: "forbidden" });
});

test("_cove operations reject callers outside the operation's list", () => {
  expect(decideOp({ op: "audit/list", stage: "ready", principal: person }).kind).toBe("hub");
  expect(decideOp({ op: "audit/list", stage: "ready", principal: client })).toMatchObject({ kind: "refuse", error: "forbidden" });
  for (const principal of [person, agent]) {
    expect(decideOp({ op: "node/create_join", stage: "ready", principal })).toMatchObject({ kind: "refuse", error: "forbidden" });
  }
});

test("the hub itself (system) skips the caller and permission steps", () => {
  const system: Principal = { kind: "system" };
  expect(decideOp({ op: "session/resume", stage: "ready", principal: system }).kind).toBe("hub");
});

test("stamping: _cove from the client is dropped, other namespaces are kept as they are", () => {
  const ext = { [COVE_EXT]: { from: { kind: "system" }, injected: true }, [FIXTURE_EXT]: { kept: true } };
  const from = { kind: "device", device: "device-phone", client: "client-1" } as const;
  expect(stampExt(ext, ["from"], { from })).toEqual({ [FIXTURE_EXT]: { kept: true }, [COVE_EXT]: { from } });
  expect(stampExt(ext, [], {})).toEqual({ [FIXTURE_EXT]: { kept: true } });
  expect(stampExt({ [COVE_EXT]: { injected: true } }, [], {})).toBeUndefined();
  expect(stampExt(undefined, ["from"], { from })).toEqual({ [COVE_EXT]: { from } });
});

test("stamping: a card answer writes by and via, a session start writes created_by and launch", () => {
  const actor = { kind: "device", device: "device-phone", client: "client-1" } as const;
  expect(stampExt(undefined, ["by"], { by: { actor, via: "app" } })).toEqual({ [COVE_EXT]: { by: { ...actor, via: "app" } } });
  const session = { created_by: actor, worktree: "worktree-1", purpose: "agent_setup" } as const;
  expect(stampExt(undefined, ["session", "launch"], { session, launch: "launch-1" })).toEqual({
    [COVE_EXT]: { created_by: actor, worktree: "worktree-1", purpose: "agent_setup", launch: "launch-1" },
  });
  // A stamp without a value is left out rather than written as null.
  expect(stampExt(undefined, ["session", "launch"], { launch: "launch-1" })).toEqual({ [COVE_EXT]: { launch: "launch-1" } });
});
