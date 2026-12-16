#!/usr/bin/env bun
// `bun run record <agent> [scenario…]`: records the standard scenarios of a
// real agent into fixtures/, with nobody at the terminal. See
// tools/dev/README.md ("Recording fixtures").
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { findAgent } from "../agents.js";
import { DEFAULT_ENV_FILE, loadAgentEnv } from "../env-file.js";
import { doctor, printDoctor } from "./doctor.js";
import { agentLab, baseEnv, hostZone, LAB_ROOT, removeSecrets, sandboxPrefix } from "./lab.js";
import { leftovers } from "./leftovers.js";
import { formatManifest, previousManifest, type ScenarioResult } from "./manifest.js";
import type { LaunchOptions, RecordProfile } from "./profile.js";
import { findProfile, recordProfiles } from "./profiles.js";
import { HOOK_TOKEN } from "./recorder.js";
import { Run } from "./run.js";
import { type Scenario, scenariosFor } from "./scenarios.js";
import { normalizeHelp } from "./scrub.js";

const REPO = join(import.meta.dir, "..", "..", "..", "..");

const PROFILES = await recordProfiles();

const USAGE = `Usage: bun run record <agent> [scenario…] [options]
       bun run record --doctor [agent]

Records the standard scenarios (spec/conformance.md) of a real agent: the
agent runs in a PTY inside a sandbox with an isolated home, a script types
and answers as the local user, and the bridge's inputs, stored records,
terminal plane and writes become fixtures/<agent>/<version>/<scenario>/.

\`--doctor\` checks this machine: the platform's sandbox tool, the agent and
its version, where its sign-in and model setting come from, and the
sandbox's guarantees through a probe running inside it.

Agents: ${PROFILES.map((a) => a.short).join(", ")} (adapters/<agent>/test/record.ts)
Scenarios: all of them by default; --list shows them.

Options:
  --doctor         check what this machine can record instead of recording
  --lab <dir>      lab directory (default ${LAB_ROOT})
  --out <dir>      fixtures directory (default fixtures/)
  --env-file <f>   local agent environment file (default .abp-dev/agent-env.json)
  --list           list scenarios and what each agent does with them
  --keep-going     go on with the next scenario after a failure
`;

function fail(message: string): never {
  process.stderr.write(`abp record: ${message}\n`);
  process.exit(2);
}

const argv = process.argv.slice(2);
const opts = { lab: LAB_ROOT, out: join(REPO, "fixtures"), envFile: DEFAULT_ENV_FILE, list: false, keepGoing: false, doctor: false };
const positional: string[] = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i]!;
  const value = () => argv[++i] ?? fail(`${a} needs a value`);
  if (a === "--lab") opts.lab = value();
  else if (a === "--out") opts.out = value();
  else if (a === "--env-file") opts.envFile = value();
  else if (a === "--list") opts.list = true;
  else if (a === "--keep-going") opts.keepGoing = true;
  else if (a === "--doctor") opts.doctor = true;
  else if (a === "-h" || a === "--help") {
    process.stdout.write(USAGE);
    process.exit(0);
  } else positional.push(a);
}

if (opts.doctor) {
  const [only, ...rest] = positional;
  if (rest.length > 0) fail("--doctor takes at most one agent");
  const agent = only === undefined ? undefined : (findProfile(PROFILES, only) ?? fail(`unknown agent ${only}`));
  const envFor = (profile: RecordProfile) => {
    const dev = findAgent(profile.adapter.id);
    return dev ? loadAgentEnv(opts.envFile, dev).vars : {};
  };
  const reports = await doctor({ profiles: PROFILES, labRoot: opts.lab, envFile: opts.envFile, envFor, secretFiles: [resolve(opts.envFile)] }, agent === undefined ? undefined : [agent]);
  process.exit(printDoctor(reports) ? 0 : 1);
}

if (opts.list) {
  const available = PROFILES.map((p) => ({ p, scenarios: scenariosFor(p) }));
  for (const name of new Set(available.flatMap(({ scenarios }) => [...scenarios.keys()]))) {
    const per = available.map(({ p, scenarios }) => `${p.short}: ${!scenarios.has(name) ? "unavailable" : p.dialect.skip?.[name] ? `skip (${p.dialect.skip[name]})` : "record"}`).join("; ");
    console.log(`${name.padEnd(28)} ${per}`);
  }
  process.exit(0);
}

const [agentName, ...names] = positional;
if (!agentName) fail("name an agent");
const agent: RecordProfile = findProfile(PROFILES, agentName) ?? fail(`unknown agent ${agentName}`);
const available = scenariosFor(agent);
const scenarios = names.length === 0 ? [...available.values()] : names.map((n) => available.get(n) ?? fail(`unknown scenario ${n} for ${agent.short}`));

const dev = findAgent(agent.adapter.id);
const secretEnv = dev ? loadAgentEnv(opts.envFile, dev).vars : {};
const secretFiles = [resolve(opts.envFile)];
const lab = agentLab(opts.lab, agent.short);

/** How a scenario launches this agent. */
function launchOptions(scenario: Scenario): LaunchOptions {
  return {
    permissions: agent.dialect.permissions?.[scenario.name] ?? scenario.permissions ?? "allow",
    trusted: scenario.trusted ?? true,
    motion: scenario.motion ?? "reduced",
  };
}

let sandbox: ReturnType<typeof sandboxPrefix> | undefined;

/** Runs the agent with an argument inside the sandbox and returns what it printed. */
function runAgent(args: readonly string[]): string {
  sandbox ??= sandboxPrefix(lab.lab, PROFILES, secretFiles, agent.short);
  const env = { ...baseEnv(lab.home), ...agent.env(lab, secretEnv, { permissions: "allow" }), ...sandbox.env };
  const r = Bun.spawnSync([...sandbox.argv, agent.program(), ...args], { env, cwd: lab.root, stdout: "pipe", stderr: "pipe" });
  return `${r.stdout.toString()}${r.stderr.toString()}`;
}

/** The agent's version, asked inside the sandbox with the lab's environment. */
function version(): string {
  const text = runAgent(["--version"]);
  const v = /\b(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)\b/.exec(text)?.[1];
  if (!v) fail(`cannot tell the version of ${agent.adapter.id}: ${text.slice(0, 200)}`);
  return v;
}

let secrets: string[] = [];
const results: ScenarioResult[] = [];
let lastRun: Run | undefined;
/** Problems with the version-level files (they may be committed, so they get the fixtures' checks). */
let versionProblems: string[] = [];
try {
  // Credentials and configuration are set up with a placeholder endpoint; each run writes its own.
  secrets = agent.setup(lab, { url: "http://127.0.0.1:1/hooks", token: HOOK_TOKEN }, secretEnv);
  if (secrets.length === 0) console.log(`no credential file copied for ${agent.adapter.id}: its sign-in must come from ${opts.envFile}`);
  const v = version();
  const versionDir = join(opts.out, agent.adapter.id, v);
  const recording = { agent: agent.adapter.id, version: v, platform: `${process.platform}-${process.arch}`, model: agent.model({ permissions: "allow" }).label };
  const previous = previousManifest(join(versionDir, "record.json"), names.length > 0, recording);
  console.log(`${agent.adapter.id} ${v}: ${scenarios.length} scenario(s)`);
  const warm = join(lab.home, ".abp-record-warm");
  if (agent.warmup && !existsSync(warm)) {
    const run = new Run({
      agent,
      profiles: PROFILES,
      secretFiles,
      lab,
      scenario: "warmup",
      description: "",
      version: v,
      secretEnv,
      launch: { permissions: "allow" },
      runDir: join(opts.lab, "runs", agent.short, "warmup"),
    });
    await run.start();
    agent.setup(lab, { url: run.rec.hookUrl, token: HOOK_TOKEN }, secretEnv);
    agent.prepare(lab, run.ws, true);
    await agent.warmup(run);
    await run.rec.stop();
    await Bun.write(warm, `${new Date().toISOString()}\n`);
    console.log("warmed up");
  }
  for (const scenario of scenarios) {
    const skip = agent.dialect.skip?.[scenario.name];
    if (skip) {
      console.log(`- ${scenario.name}: skipped (${skip})`);
      results.push({ scenario: scenario.name, ok: true });
      continue;
    }
    const started = Date.now();
    const runDir = join(opts.lab, "runs", agent.short, scenario.name);
    const run = new Run({
      agent,
      profiles: PROFILES,
      secretFiles,
      lab,
      scenario: scenario.name,
      description: scenario.description,
      version: v,
      secretEnv,
      launch: launchOptions(scenario),
      // A version inside the supported range is recorded as writable even when it is not in the tested list yet: the recording is
      // how a version comes to be tested. The policy scenario itself keeps the default (D16).
      config: {
        allow_untested_writes: scenario.name !== "untested-version",
        ...(scenario.config ? scenario.config({ agent: agent.adapter.id, version: v }) : {}),
      },
      ...(scenario.reportVersion ? { reportedVersion: scenario.reportVersion(v) } : {}),
      runDir,
    });
    lastRun = run;
    try {
      await run.start();
      // Each run gets its own endpoint (the agent's hook files read it at hook time).
      agent.setup(lab, { url: run.rec.hookUrl, token: HOOK_TOKEN }, secretEnv);
      agent.prepare(lab, run.ws, scenario.trusted ?? true);
      await scenario.run(run);
      const { dir, problems } = await run.finish(opts.out);
      const took = ((Date.now() - started) / 1000).toFixed(0);
      if (problems.length > 0) {
        console.log(`✗ ${scenario.name} (${took}s): ${problems.length} problem(s), see ${join(runDir, "problems.txt")}\n  ${problems.slice(0, 5).join("\n  ")}`);
        // The manifest may be committed with a new baseline: its failure reasons are scrubbed like the fixtures.
        results.push({ scenario: scenario.name, ok: false, detail: run.rec.scrubber.text(problems[0]!) });
      } else {
        const shown = dir.startsWith(`${REPO}/`) ? dir.slice(REPO.length + 1) : dir;
        console.log(`✓ ${scenario.name} (${took}s) → ${shown}${run.notes.length ? `\n  ${run.notes.join("\n  ")}` : ""}`);
        results.push({ scenario: scenario.name, ok: true });
      }
    } catch (error) {
      const message = (error as Error).message;
      console.log(`✗ ${scenario.name}: ${message.split("\n")[0]}\n  log: ${join(runDir, "recorder.log")}`);
      await Bun.write(join(runDir, "error.txt"), message);
      await run.rec.stop().catch(() => undefined);
      run.cleanup();
      results.push({ scenario: scenario.name, ok: false, detail: run.rec.scrubber.text(message.split("\n")[0]!) });
      if (!opts.keepGoing) break;
    }
  }
  // What the recording as a whole says: the version it took, the platform, and every scenario's outcome (failed ones included,
  // so `upgrade-check` can tell why a scenario is missing).
  mkdirSync(versionDir, { recursive: true });
  const versionFiles: { name: string; text: string }[] = [];
  try {
    const help = normalizeHelp(runAgent(["--help"]));
    if (help.trim() !== "") versionFiles.push({ name: "help.txt", text: lastRun === undefined ? help : lastRun.rec.scrubber.text(help) });
  } catch (error) {
    console.log(`no help.txt: ${(error as Error).message.split("\n")[0]}`);
  }
  versionFiles.push({
    name: "record.json",
    text: formatManifest({ ...recording, date: new Date().toISOString(), scenarios: results, skipped: agent.dialect.skip ?? {} }, previous),
  });
  // A version directory may be committed with a new baseline: its files go through the same checks as the scenarios.
  versionProblems = [];
  for (const file of versionFiles) {
    for (const leftover of leftovers(file.name, file.text)) versionProblems.push(`${file.name}:${leftover.line} ${leftover.rule}${leftover.encoded ? " (base64)" : ""}`);
    const zone = hostZone();
    if (zone !== undefined && file.text.includes(zone)) versionProblems.push(`${file.name}: the host's time zone`);
  }
  if (versionProblems.length === 0) for (const file of versionFiles) writeFileSync(join(versionDir, file.name), file.text);
  else console.log(`✗ version files not written: ${versionProblems.slice(0, 5).join("; ")}`);
} finally {
  removeSecrets(secrets);
}
await Bun.write(join(opts.lab, "runs", agent.short, "summary.json"), JSON.stringify(results, null, 2));
process.exit(results.every((r) => r.ok) && versionProblems.length === 0 ? 0 : 1);
