/**
 * Runs every fixture in the repository against the adapters in `adapters/`.
 * Adapters are discovered, not listed: adding `adapters/<agent>/` and
 * `fixtures/<agent>/` is enough for its fixtures to run here.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { type AgentDefinition, isAgentDefinition, lastIndex } from "@agent-bridge/adapter";
import { CAPABILITY_PARAMS, isJsonObject, knownEvent, PROTOCOL_SCHEMAS, SubscribeResultSchema, utf8Decode } from "@agent-bridge/protocol";
import { FrameDecoder } from "@agent-bridge/wire";

import { type FixtureReport, fixtureName, loadFixture, replayBridge, replaySettingsOf, runBridgeReplay, runFixtures, stateFromEvents } from "../src/index.js";
import { nodeFs, ROOT } from "./node-fs.js";

/** Adapter directories: every directory under `adapters/` but `_template` (registered nowhere). */
const adapterDirs = readdirSync(`${ROOT}/adapters`, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && !entry.name.startsWith("_"))
  .map((entry) => entry.name)
  .sort();

/** The agent definitions each adapter directory exports. */
async function discoverAdapters(): Promise<Map<string, AgentDefinition[]>> {
  const byDir = new Map<string, AgentDefinition[]>();
  for (const dir of adapterDirs) {
    const module = (await import(`${ROOT}/adapters/${dir}/src/index.ts`)) as Record<string, unknown>;
    byDir.set(dir, [...new Set(Object.values(module).filter(isAgentDefinition))]);
  }
  return byDir;
}

const byDir = await discoverAdapters();
const agents = [...new Set([...byDir.values()].flat())];
const reports = runFixtures(nodeFs, `${ROOT}/fixtures`, agents);

test("adapters are discovered from adapters/: each directory exports its agent, named like the directory", () => {
  expect(adapterDirs.length).toBeGreaterThan(0);
  for (const dir of adapterDirs) expect([dir, byDir.get(dir)!.map((a) => a.id)]).toEqual([dir, [dir]]);
  expect(agents.map((a) => a.id).sort()).toEqual(adapterDirs);
});

describe("repository fixtures", () => {
  test("there are fixtures, and every one has an adapter", () => {
    expect(reports.length).toBeGreaterThan(0);
    expect(reports.filter((r) => r.decoder.kind === "skip" && r.decoder.reason.startsWith("no adapter")).map((r) => fixtureName(r.id))).toEqual([]);
  });
  for (const report of reports as FixtureReport[]) {
    test(fixtureName(report.id), () => {
      for (const outcome of [report.decoder, report.bridge]) {
        if (outcome.kind === "fail") throw new Error(JSON.stringify(outcome.mismatches, null, 2));
      }
    });
  }
});

function loadRecorded(agentId: string, dir: string) {
  const loaded = loadFixture(nodeFs, dir);
  if (!loaded.ok) throw new Error(loaded.error);
  const fixture = loaded.value;
  return { agent: agents.find((a) => a.id === agentId)!, inputs: [...fixture.bridge!], settings: replaySettingsOf(fixture) };
}

function recorded(agent: string, scenario: string) {
  const { version } = reports.find((r) => r.id.agent === agent && r.id.scenario === scenario)!.id;
  return loadRecorded(agent, `${ROOT}/fixtures/${agent}/${version}/${scenario}`);
}

test.each(["before", "after"])("a child's question opened %s parent completion stays pending until the recorded answer", (order) => {
  // agy 1.6.0 sub-agents have no ask_question tool; the 1.5.32 recording stays beside the adapter tests for this rule.
  const { agent, inputs, settings } = loadRecorded("agy", `${ROOT}/adapters/agy/test/legacy/agy/1.5.32/question-subagent`);
  // The child transcript and parent Stop can arrive in either order. Move the hook with its empty transcript read.
  const stop = inputs.findIndex((i) => i.type === "hook_http" && utf8Decode(i.request.body).includes('"hookEventName":"Stop"'));
  const question = inputs.find((i) => i.type === "file_read" && utf8Decode(i.bytes).includes('"name":"ask_question"'));
  if (stop < 0 || question?.type !== "file_read") throw new Error("missing parent Stop or child question");
  const recordedOrder = inputs.indexOf(question) < stop ? "before" : "after";
  if (recordedOrder !== order) {
    const next = inputs[stop + 1];
    if (next?.type !== "file_read" || next.bytes.length !== 0) throw new Error("expected an empty transcript read immediately after parent Stop");
    const block = inputs.splice(stop, 2);
    const at = inputs.indexOf(question) + (order === "before" ? 1 : 0);
    inputs.splice(at, 0, ...block.map((input) => ({ ...input, now_ms: question.now_ms })));
  }
  const { events } = replayBridge(agent, inputs, settings);
  const changes = events.flatMap(({ event }) => {
    const e = knownEvent(event);
    return e?.type === "interaction_opened" || e?.type === "interaction_updated" ? [e.interaction] : [];
  });
  const first = changes[0]!;
  const end = events.findIndex(({ event }) => {
    const e = knownEvent(event);
    return e?.type === "turn_updated" && e.turn.id === first.turn && e.turn.status === "completed";
  });
  const opened = events.findIndex(({ event }) => event.type === "interaction_opened");
  expect(opened).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThanOrEqual(0);
  expect(opened < end).toBe(order === "before");
  const snapshot = stateFromEvents(events.slice(0, Math.max(opened, end) + 1))!;
  expect(snapshot.turns).toMatchObject([{ id: first.turn, status: "completed" }]);
  expect(snapshot.interactions).toMatchObject([{ kind: "question", state: "pending", subagent: { id: snapshot.session.state.subagents![0]!.id } }]);
  expect(changes.filter((card) => card.state !== "pending")).toMatchObject([{ id: first.id, occurrence: first.occurrence, state: "resolved", resolution: { outcome: "answered" } }]);
});

test("a late update to a completed turn preserves the child's permission until session close", () => {
  const { agent, inputs, settings } = recorded("claude-code", "permission-subagent");
  // The child's permission hook can arrive before or after parent Stop and its transcript read.
  // Replay Stop, then the permission, then the late duration in either recording order.
  const duration = inputs.findIndex((i) => i.type === "file_read" && utf8Decode(i.bytes).includes("turn_duration"));
  const permission = inputs.findIndex((i) => i.type === "hook_http" && utf8Decode(i.request.body).includes("PermissionRequest"));
  const hook = inputs[permission];
  const read = inputs[duration];
  if (read?.type !== "file_read" || hook?.type !== "hook_http") throw new Error("missing duration or permission hook");
  const now_ms = Math.max(read.now_ms, hook.now_ms);
  const before = inputs.slice(0, Math.max(duration, permission)).filter((i) => i !== read && i !== hook);
  // Close before the recorded refusal so the child still needs an answer when the session ends.
  const close = inputs.find((i) => i.type === "close_session");
  if (!close) throw new Error("missing session close");
  const { events } = replayBridge(agent, [...before, { ...hook, now_ms }, { ...read, now_ms }, close], settings);
  const order = events.flatMap(({ event }) => {
    const e = knownEvent(event);
    if (e?.type === "turn_updated" && e.turn.status === "completed") return ["completed"];
    return e?.type === "interaction_opened" ? ["opened"] : [];
  });
  expect(order).toEqual(["completed", "opened", "completed"]);
  const atUpdate = stateFromEvents(events.slice(0, lastIndex(events, ({ event }) => event.type === "turn_updated") + 1))!;
  const card = atUpdate.interactions[0]!;
  expect(atUpdate.turns).toMatchObject([{ id: card.turn, status: "completed" }]);
  expect(card).toMatchObject({ kind: "permission", state: "pending", subagent: { id: atUpdate.session.state.subagents![0]!.id } });
  expect(stateFromEvents(events)!.interactions).toMatchObject([{ id: card.id, state: "cancelled", resolution: { cancel_reason: "session_closed" } }]);
});

test("a rewind replay uses turn positions from this replay even when the recording numbered fewer events", () => {
  const loaded = loadFixture(nodeFs, `${ROOT}/fixtures/echo/1.0.0/rewind`);
  if (!loaded.ok) throw new Error(loaded.error);
  const fixture = loaded.value;
  const inputs = fixture.bridge!.map((input) => {
    if (input.type !== "turns_read") return input;
    const turns = input.page.turns.map((turn) => ({ ...turn, pos: turn.pos - 1 }));
    return { ...input, page: { ...input.page, turns } };
  });
  const replay = replayBridge(agents.find((a) => a.id === "echo")!, inputs, replaySettingsOf(fixture));
  expect(replay.state?.turns.map((turn) => turn.id)).toEqual(["t1"]);
});

test("a stored fork upgrades from its old decoder and serves the recovered origin and history to a client", () => {
  const loaded = loadFixture(nodeFs, `${import.meta.dir}/fixtures/claude-code/2.1.322/fork-decoder-upgrade`);
  if (!loaded.ok) throw new Error(loaded.error);
  const fixture = loaded.value;
  const agent = agents.find((agent) => agent.id === fixture.id.agent)!;
  const replay = replayBridge(agent, fixture.bridge!, replaySettingsOf(fixture));
  const origin = { kind: "fork", from_session: "00000000-0000-7000-8000-000000000001", from_item: "archived-reply" };
  expect(replay.outputs.filter((out) => out.type === "read_events")).toMatchObject([{ epoch: 1, from: 1, to: 2 }]);
  expect(replay.events[0]).toMatchObject({ epoch: 2, seq: 1, event: { type: "session_updated", patch: { origin } } });
  expect(replay.raw).toEqual(fixture.raw);

  const decoder = new FrameDecoder();
  const frames = replay.outputs.flatMap((out) => (out.type === "client_send" && out.conn === "phone" ? decoder.push(out.bytes).frames : []));
  const reply = frames.map((frame) => JSON.parse(utf8Decode(frame.payload))).find((message) => message.id === 2);
  const sub = SubscribeResultSchema.parse(reply?.result);
  if (sub.mode !== "snapshot") throw new Error("expected a snapshot of the upgraded fork");
  expect(sub.snapshot.cursor.epoch).toBe(2);
  expect(sub.snapshot.session.origin).toEqual(origin);
  expect(sub.snapshot.items.map((item) => item.id)).toEqual(["archived-user", "archived-reply", "prompt-continued-turn"]);
});

test("a bridge replay compares what it writes to the agent byte for byte", () => {
  const echo = agents.find((a) => a.id === "echo")!;
  const fixture = loadFixture(nodeFs, `${ROOT}/fixtures/echo/1.0.0/terminal-turn`);
  if (!fixture.ok) throw new Error(fixture.error);
  expect(fixture.value.expectedWrites?.length).toBeGreaterThan(0);
  expect(runBridgeReplay(echo, fixture.value)).toEqual({ kind: "pass" });
  // The typed prompt, one byte different.
  const writes = fixture.value.expectedWrites!.map((w) => (typeof w === "object" && w !== null && !Array.isArray(w) && w.durable === true ? { ...w, bytes: btoa("list the filez") } : w));
  const result = runBridgeReplay(echo, { ...fixture.value, expectedWrites: writes });
  expect(result.kind === "fail" && result.mismatches.map((m) => m.what)).toEqual(["expected.writes.jsonl"]);
});

test("hook files of every adapter: no http entries, installing twice changes nothing, uninstalling leaves nothing", async () => {
  const { hookConfigProblems } = await import("../src/index.js");
  expect(agents.flatMap(hookConfigProblems)).toEqual([]);
});

/** Draft 2020-12 keywords whose values contain subschemas. Values of const, enum and annotations are data. */
const SCHEMA_MAPS = new Set(["properties", "patternProperties", "$defs", "dependentSchemas"]);
const SCHEMA_LISTS = new Set(["anyOf", "oneOf", "allOf", "prefixItems"]);
const SUBSCHEMAS = new Set(["items", "additionalProperties", "propertyNames", "not", "if", "then", "else", "contains", "unevaluatedProperties", "unevaluatedItems", "contentSchema"]);
const CONSTRAINING = ["type", "$ref", "anyOf", "oneOf", "allOf", "const", "enum", "not", "pattern"];

/** Nodes of a JSON Schema document that accept anything: true, an empty schema, or annotations alone. */
function degenerate(node: unknown, path = ""): string[] {
  if (node === true) return [path || "(root)"];
  if (!isJsonObject(node)) return [];
  const found = CONSTRAINING.some((key) => key in node) ? [] : [path || "(root)"];
  for (const [key, value] of Object.entries(node)) {
    const child = path ? `${path}.${key}` : key;
    if (SCHEMA_MAPS.has(key) && isJsonObject(value)) {
      for (const [name, schema] of Object.entries(value)) found.push(...degenerate(schema, `${child}.${name}`));
    } else if (SCHEMA_LISTS.has(key) && Array.isArray(value)) {
      for (const [index, schema] of value.entries()) found.push(...degenerate(schema, `${child}[${index}]`));
    } else if (SUBSCHEMAS.has(key)) found.push(...degenerate(value, child));
  }
  return found;
}

test("no generated JSON Schema degenerates to {} or a schema that accepts anything", () => {
  // The check itself finds them.
  expect(degenerate({ type: "object", properties: { a: {}, b: { type: "string" } }, additionalProperties: true })).toEqual(["properties.a", "additionalProperties"]);
  expect(degenerate({ const: true, examples: [true, { properties: { a: {} } }] })).toEqual([]);
  expect(degenerate({ type: "array", items: { anyOf: [true, { const: false }] } })).toEqual(["items.anyOf[0]"]);
  const found: string[] = [];
  for (const name of readdirSync(`${ROOT}/schema`).filter((f) => f.endsWith(".json") && f !== "method-categories.json")) {
    const doc = JSON.parse(readFileSync(`${ROOT}/schema/${name}`, "utf8")) as unknown;
    for (const path of degenerate(doc)) found.push(`${name}: ${path}`);
  }
  expect(found).toEqual([]);
});

const schemaFiles = new Set(
  readdirSync(`${ROOT}/schema`)
    .filter((f) => f.endsWith(".json"))
    .map((f) => f.slice(0, -".json".length)),
);

/** Markdown files under `dir`, recursively. */
function markdown(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? markdown(`${dir}/${entry.name}`) : entry.name.endsWith(".md") ? [`${dir}/${entry.name}`] : []));
}

test("every type the spec lists in a type table or links to has a schema file", () => {
  const missing: string[] = [];
  for (const file of markdown(`${ROOT}/spec`)) {
    const text = readFileSync(file, "utf8");
    const where = file.slice(ROOT.length + 1);
    for (const [, name] of text.matchAll(/schema\/([A-Za-z]+)\.json/g)) if (!schemaFiles.has(name!)) missing.push(`${where}: schema/${name}.json`);
    // Rows of tables whose first column is headed `Type`: every name in that column.
    let inTypes = false;
    for (const line of text.split("\n")) {
      if (!line.startsWith("|")) {
        inTypes = false;
        continue;
      }
      const first = line.split("|")[1]!.trim();
      if (first === "Type") inTypes = true;
      else if (inTypes) for (const [, name] of first.matchAll(/`([A-Za-z]+)`/g)) if (!schemaFiles.has(name!)) missing.push(`${where}: ${name}`);
    }
  }
  expect(missing).toEqual([]);
});

test("every card with parameters names their schema and lists its fields; every capability schema has a card", () => {
  const names = new Map(Object.entries(PROTOCOL_SCHEMAS).map(([name, schema]) => [schema as unknown, name]));
  const listed = new Map<string, Set<string>>();
  const problems: string[] = [];
  for (const file of readdirSync(`${ROOT}/spec/capabilities`).filter((f) => /@\d+\.yaml$/.test(f))) {
    const key = file.slice(0, -".yaml".length);
    const text = readFileSync(`${ROOT}/spec/capabilities/${file}`, "utf8");
    const named = /^params_schema: (\w+)$/m.exec(text)?.[1];
    const block = /^params:(.*)\n((?:(?: {2}.*)?\n)*)/m.exec(text);
    const fields = block === null || block[1]!.trim() === "{}" ? [] : [...block[2]!.matchAll(/^ {2}([a-z_]+):/gm)].map((m) => m[1]!);
    const schema = (CAPABILITY_PARAMS as Readonly<Record<string, unknown>>)[key];
    const expected = schema === undefined ? undefined : names.get(schema);
    if (named !== expected) problems.push(`${file}: params_schema is ${named ?? "absent"}, CAPABILITY_PARAMS says ${expected ?? "none"}`);
    if (named === undefined) {
      if (fields.length > 0) problems.push(`${file}: parameters without params_schema`);
      continue;
    }
    if (!schemaFiles.has(named)) problems.push(`${file}: no schema/${named}.json`);
    const properties = Object.keys((JSON.parse(readFileSync(`${ROOT}/schema/${named}.json`, "utf8")) as { properties?: object }).properties ?? {});
    for (const field of fields) if (!properties.includes(field)) problems.push(`${file}: ${field} is not a field of ${named}`);
    for (const field of fields) listed.set(named, (listed.get(named) ?? new Set()).add(field));
  }
  // A schema shared by several cards (the answer capabilities) has each field listed by at least one of them.
  for (const schema of new Set(Object.values(CAPABILITY_PARAMS))) {
    const name = names.get(schema)!;
    const properties = Object.keys(schema.shape);
    const missing = properties.filter((p) => !listed.get(name)?.has(p));
    if (missing.length > 0) problems.push(`${name}: no card lists ${missing.join(", ")}`);
  }
  expect(problems).toEqual([]);
});
