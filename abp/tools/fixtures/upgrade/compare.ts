// One scenario of a new recording against the baseline: the recording
// replays, the decoder has nothing to report, and the normalized state, the
// keys written to the agent, the native record vocabulary and the screens
// have the same shape. Every difference points at the file and line it came
// from.
import type { AgentDefinition } from "@agent-bridge/adapter";
import { type Fixture, replayBridge, replaySettingsOf, runBridgeReplay } from "@agent-bridge/conformance";
import { parseJson, rawRecordText } from "@agent-bridge/protocol";

import { decodeDiagnostics, diffJson, screenShapes, show, stateShape, terminalKeys } from "./shape.js";
import type { Difference } from "./types.js";

/** The record types, fields and hook payload fields one recording wrote. */
export interface Vocabulary {
  readonly types: ReadonlyMap<string, number>;
  readonly fields: ReadonlyMap<string, number>;
  readonly hooks: ReadonlyMap<string, number>;
  readonly hookFields: ReadonlyMap<string, number>;
}

/** Collects the native record vocabulary of a fixture, with the line each one first appeared on. */
export function vocabulary(fixture: Fixture): Vocabulary {
  const types = new Map<string, number>();
  const fields = new Map<string, number>();
  const hooks = new Map<string, number>();
  const hookFields = new Map<string, number>();
  const add = (map: Map<string, number>, key: string, line: number) => {
    if (!map.has(key)) map.set(key, line);
  };
  fixture.raw.forEach((record, index) => {
    const text = rawRecordText(record);
    if (text === undefined) return;
    const parsed = parseJson(text);
    if (!parsed.ok) return;
    const body = parsed.value as Record<string, unknown>;
    const number = index + 1;
    if (record.channel === "hook") {
      const event = record.label ?? (typeof body.hook_event_name === "string" ? body.hook_event_name : "(unnamed)");
      add(hooks, `hook:${event}`, number);
      for (const key of Object.keys(body)) add(hookFields, `${event}.${key}`, number);
      return;
    }
    if (record.channel === "transcript") {
      const type = typeof body.type === "string" ? body.type : "(no type)";
      add(types, `record:${type}`, number);
      for (const key of Object.keys(body)) add(fields, `${type}.${key}`, number);
      const payload = body.payload as Record<string, unknown> | undefined;
      if (payload !== null && typeof payload === "object" && !Array.isArray(payload)) {
        if (typeof payload.type === "string") add(types, `record:${type}/${payload.type}`, number);
        for (const key of Object.keys(payload)) add(fields, `${type}.payload.${key}`, number);
      }
    }
  });
  return { types, fields, hooks, hookFields };
}

/** Compares two vocabulary maps, one difference per key and side, up to 30. */
function compareVocabulary(baseline: ReadonlyMap<string, number>, recorded: ReadonlyMap<string, number>, kind: string, scenario: string, push: (d: Difference) => void): void {
  const limit = 30;
  let count = 0;
  for (const [key, line] of recorded) {
    if (baseline.has(key) || count++ >= limit) continue;
    push({ scenario, check: kind, summary: `${key} appeared`, evidence: { side: "recorded", file: "raw.jsonl", line } });
  }
  for (const [key, line] of baseline) {
    if (recorded.has(key) || count++ >= limit) continue;
    push({ scenario, check: kind, summary: `${key} no longer appears`, evidence: { side: "baseline", file: "raw.jsonl", line } });
  }
}

export interface CompareScenarioOptions {
  readonly adapter: AgentDefinition;
  readonly baseline: Fixture;
  readonly recorded: Fixture;
  readonly push: (difference: Difference) => void;
  readonly note: (text: string) => void;
}

/** Compares one scenario; returns false when the recorded fixture does not replay. */
export function compareScenario(options: CompareScenarioOptions): boolean {
  const { adapter, baseline, recorded, push, note } = options;
  const scenario = recorded.id.scenario;
  const baselineSettings = replaySettingsOf(baseline);
  const recordedSettings = replaySettingsOf(recorded);
  const base = replayBridge(adapter, baseline.bridge ?? [], baselineSettings);
  const rec = replayBridge(adapter, recorded.bridge ?? [], recordedSettings);
  if (recorded.bridge === undefined) push({ scenario, check: "recording", summary: "no bridge.jsonl: the recording holds no bridge inputs", evidence: { side: "recorded", file: "meta.json" } });

  const replay = runBridgeReplay(adapter, recorded);
  let replays = true;
  if (replay.kind === "fail") {
    replays = false;
    for (const mismatch of replay.mismatches.slice(0, 5)) {
      push({
        scenario,
        check: "replay",
        summary: `${mismatch.what}${mismatch.index === undefined ? "" : `[${mismatch.index}]`} differs: ${show(mismatch.actual)} (expected ${show(mismatch.expected)})`,
        evidence: { side: "recorded", file: "bridge.jsonl" },
      });
    }
    if (replay.mismatches.length > 5) note(`${scenario}: ${replay.mismatches.length - 5} more replay mismatches`);
  }

  for (const diagnostic of decodeDiagnostics(adapter, recorded).slice(0, 10)) {
    push({ scenario, check: "decode_diagnostic", summary: diagnostic, evidence: { side: "recorded", file: "raw.jsonl" } });
  }

  const stateDiffs = diffJson(stateShape(base.state), stateShape(rec.state));
  for (const d of stateDiffs) push({ scenario, check: "state_shape", summary: `${d.path}: ${show(d.baseline)} → ${show(d.recorded)}`, evidence: { side: "recorded", file: "bridge.jsonl" } });
  if (stateDiffs.length >= 40) note(`${scenario}: state shape differences were cut at 40`);

  for (const d of diffJson(terminalKeys(base.outputs), terminalKeys(rec.outputs))) {
    push({ scenario, check: "agent_keys", summary: `${d.path}: ${show(d.baseline)} → ${show(d.recorded)}`, evidence: { side: "recorded", file: "bridge.jsonl" } });
  }

  const baseVocabulary = vocabulary(baseline);
  const recVocabulary = vocabulary(recorded);
  compareVocabulary(baseVocabulary.types, recVocabulary.types, "native_record_type", scenario, push);
  compareVocabulary(baseVocabulary.fields, recVocabulary.fields, "native_record_field", scenario, push);
  compareVocabulary(baseVocabulary.hooks, recVocabulary.hooks, "hook_event", scenario, push);
  compareVocabulary(baseVocabulary.hookFields, recVocabulary.hookFields, "hook_field", scenario, push);

  const baseScreens = screenShapes(adapter, baseline);
  const recScreens = screenShapes(adapter, recorded);
  if (baseScreens !== undefined && recScreens !== undefined) {
    for (const [name, before] of baseScreens) {
      const after = recScreens.get(name);
      if (after === undefined) {
        note(`${scenario}: the baseline's screen ${name} was not recorded`);
        continue;
      }
      if (before.recognized && !after.recognized) {
        push({ scenario, check: "screen_unrecognized", summary: `the parser no longer recognizes the screen`, evidence: { side: "recorded", file: "screens", snapshot: name } });
        continue;
      }
      for (const d of diffJson(before, after).slice(0, 10)) {
        push({ scenario, check: "screen_shape", summary: `${d.path}: ${show(d.baseline)} → ${show(d.recorded)}`, evidence: { side: "recorded", file: "screens", snapshot: name } });
      }
    }
    for (const name of recScreens.keys()) if (!baseScreens.has(name)) note(`${scenario}: the recording added screen ${name}`);
  }
  return replays;
}
