/**
 * Writes the expected results of a real agent's recorded fixtures once its
 * decoder exists: `expected.items.jsonl` (what the decoder makes of
 * `raw.jsonl`) and `expected.state.json` (the timeline a bridge replay of
 * `bridge.jsonl` ends with). The files are a starting point, not a verdict:
 * read them against the recording (the screens, the notes) and fix the
 * decoder where they disagree, then write them again. `git diff` shows what
 * a decoder change did to every scenario.
 *
 *   bun tools/fixtures/expected.ts <agent> [--raw] [--writes] [scenario…]
 *   Add --raw to regenerate the bridge journal for each selected scenario (all by default).
 */
import { writeFileSync } from "node:fs";

import { type AgentDefinition, compareAgentVersions, isAgentDefinition, parseAgentVersion } from "@agent-bridge/adapter";
import { agentWrites, decodeFixture, loadFixture, replayBridge, replaySettingsOf } from "@agent-bridge/conformance";

import { nodeFs, ROOT } from "./node-fs.js";

const [agentId, ...args] = process.argv.slice(2);
const raw = args.includes("--raw");
const writes = args.includes("--writes");
const scenarios = args.filter((arg) => arg !== "--raw" && arg !== "--writes");
if (writes && !scenarios.length) throw new Error("select the scenarios whose native keys changed");
if (agentId === undefined) {
  console.error("usage: bun tools/fixtures/expected.ts <agent> [--raw] [--writes] [scenario…]");
  process.exit(2);
}
const module = (await import(`${ROOT}/adapters/${agentId}/src/index.ts`)) as Record<string, unknown>;
const agent = Object.values(module).find((v): v is AgentDefinition => isAgentDefinition(v) && v.id === agentId);
if (!agent) throw new Error(`adapters/${agentId} exports no agent ${agentId}`);

const versions = (nodeFs.list(`${ROOT}/fixtures/${agentId}`) ?? []).filter((e) => e.dir).map((e) => e.name);
const version = versions
  .flatMap((text) => {
    const parsed = parseAgentVersion(text);
    return parsed === undefined ? [] : [{ text, parsed }];
  })
  .sort((a, b) => compareAgentVersions(b.parsed, a.parsed))[0]?.text;
if (version === undefined) throw new Error(`no fixtures for ${agentId}`);

const jsonl = (values: readonly unknown[]) => values.map((v) => `${JSON.stringify(v)}\n`).join("");

for (const scenario of (nodeFs.list(`${ROOT}/fixtures/${agentId}/${version}`) ?? [])
  .filter((e) => e.dir)
  .map((e) => e.name)
  .sort()) {
  if (scenarios.length > 0 && !scenarios.includes(scenario)) continue;
  const dir = `${ROOT}/fixtures/${agentId}/${version}/${scenario}`;
  const loaded = loadFixture(nodeFs, dir);
  if (!loaded.ok) throw new Error(loaded.error);
  const fixture = loaded.value;
  // As the golden test decodes and the replay runs it, so these are exactly what it compares against.
  const items = decodeFixture(agent, fixture);
  writeFileSync(`${dir}/expected.items.jsonl`, jsonl(items));
  if (fixture.bridge) {
    const replay = replayBridge(agent, fixture.bridge, replaySettingsOf(fixture));
    if (writes) writeFileSync(`${dir}/expected.writes.jsonl`, jsonl(agentWrites(replay.outputs)));
    if (raw) writeFileSync(`${dir}/raw.jsonl`, jsonl(replay.raw));
    writeFileSync(`${dir}/expected.state.json`, `${JSON.stringify(replay.state ?? null, null, 2)}\n`);
  }
  console.log(`${scenario}: ${items.length} items${fixture.bridge ? ", state" : ""}`);
}
