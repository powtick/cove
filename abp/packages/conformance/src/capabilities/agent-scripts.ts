/**
 * The real agents' capability scripts in a repository: every adapter
 * directory with a `test/script.ts` gets a script built from its recorded
 * fixtures (the newest version directory under `fixtures/<agent>/`), and its
 * expected outcome per case from `test/cases.json`. The caller passes the
 * file system and the way to load a script module; nothing here reads files
 * by itself. The repository test and `tools/fixtures/agent-cases.ts` use it.
 */
import { compareAgentVersions, parseAgentVersion } from "@agent-bridge/adapter";

import { type Fixture, type FixtureFs, loadFixture } from "../fixture.js";
import { type ScriptKit, scriptKit } from "./fixture-script.js";
import { capabilityCases, type RunnableCase } from "./index.js";
import type { AgentScript } from "./script.js";

/** What `cases.json` holds. */
export interface CaseExpectations {
  /** The fixture version the expectations were taken from. */
  readonly version: string;
  /** Cases that fail on the recordings for now, with why. */
  readonly failing: Readonly<Record<string, string>>;
  /** Cases that pass. */
  readonly passing: readonly string[];
  /** Cases that are skipped, with why (what the adapter or the script lacks). */
  readonly skipped: Readonly<Record<string, string>>;
}

/** One agent's script with its cases and their expected outcome. */
export interface AgentScriptEntry {
  /** The adapter directory (and the fixture directory) name. */
  readonly dir: string;
  readonly version: string;
  readonly script: AgentScript;
  readonly cases: readonly RunnableCase[];
  readonly expectations?: CaseExpectations;
  readonly expectationsPath: string;
}

/** Where the scripts are and how to read them. */
export interface AgentScriptSource {
  /** Repository root: `adapters/` and `fixtures/` are under it. */
  readonly root: string;
  readonly fs: FixtureFs;
  /** Loads a script module (`adapters/<dir>/test/script.ts`), whose default export makes the script from the kit. */
  importScript(path: string): Promise<{ readonly default: (kit: ScriptKit) => AgentScript }>;
}

/** Name of a case in `cases.json`. */
export const caseKey = (c: { card: string; title: string }): string => `${c.card}: ${c.title}`;

/** The newest of some version directory names. */
function newest(versions: readonly string[]): string | undefined {
  return versions
    .flatMap((text) => {
      const version = parseAgentVersion(text);
      return version === undefined ? [] : [{ text, version }];
    })
    .sort((a, b) => compareAgentVersions(b.version, a.version))[0]?.text;
}

/** Every adapter's fixture-driven script with its cases, by adapter directory. */
export async function agentScripts(source: AgentScriptSource): Promise<AgentScriptEntry[]> {
  const { root, fs } = source;
  const out: AgentScriptEntry[] = [];
  const dirs = (fs.list(`${root}/adapters`) ?? []).filter((e) => e.dir && !e.name.startsWith("_")).map((e) => e.name);
  for (const dir of dirs.sort()) {
    const tests = fs.list(`${root}/adapters/${dir}/test`) ?? [];
    if (!tests.some((e) => !e.dir && e.name === "script.ts")) continue;
    const version = newest((fs.list(`${root}/fixtures/${dir}`) ?? []).filter((e) => e.dir).map((e) => e.name));
    if (!version) continue;
    const fixtures: Fixture[] = [];
    for (const scenario of (fs.list(`${root}/fixtures/${dir}/${version}`) ?? [])
      .filter((e) => e.dir)
      .map((e) => e.name)
      .sort()) {
      const loaded = loadFixture(fs, `${root}/fixtures/${dir}/${version}/${scenario}`);
      if (!loaded.ok) throw new Error(loaded.error);
      fixtures.push(loaded.value);
    }
    const module = await source.importScript(`${root}/adapters/${dir}/test/script.ts`);
    const script = module.default(scriptKit(dir, version, fixtures));
    const expectationsPath = `${root}/adapters/${dir}/test/cases.json`;
    const text = fs.read(expectationsPath);
    const expectations = text === undefined ? undefined : (JSON.parse(text) as CaseExpectations);
    out.push({ dir, version, script, cases: capabilityCases(script), ...(expectations ? { expectations } : {}), expectationsPath });
  }
  return out;
}
