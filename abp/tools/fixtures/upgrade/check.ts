// `bun run upgrade-check <agent> --recorded <dir>`: what can be decided
// about a new agent version from its recording, and what an agent has to
// judge. The checks are the ones the upgrade SOP lists; each difference
// names the scenario, the file and (where it has one) the line.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { type AgentDefinition, compareAgentVersions, defineAgent, manifestOf, parseAgentVersion, resolveProfile } from "@agent-bridge/adapter";
import { type CaseExpectations, capabilityCases, caseKey, type Fixture, loadFixture, runBridgeReplay, runDecoderGolden, scriptKit } from "@agent-bridge/conformance";

import { recordProfiles } from "../../dev/src/record/profiles.js";
import { nodeFs, ROOT } from "../node-fs.js";
import { compareScenario } from "./compare.js";
import { helpFlags, show } from "./shape.js";
import type { Difference, UpgradeCheck, UpgradeReport } from "./types.js";

/** What a recording's `record.json` says. */
export interface RecordManifest {
  readonly agent: string;
  readonly version: string;
  readonly platform?: string;
  readonly date?: string;
  readonly model?: string;
  readonly scenarios?: readonly { readonly scenario: string; readonly ok: boolean; readonly detail?: string }[];
  readonly skipped?: Readonly<Record<string, string>>;
}

export interface UpgradeOptions {
  readonly agent: string;
  /** The `--out` directory a recording was written to, or its `<agent>/<version>` directory. */
  readonly recorded: string;
  /** The baseline version under `fixtures/<agent>/`; the newest when absent. */
  readonly baseline?: string;
  /** The repository's fixtures (default `fixtures/`). */
  readonly fixturesRoot?: string;
  /** Runs the capability cases on the recorded fixtures; tests pass their own. */
  readonly runCases?: (agent: string, version: string, fixtures: readonly Fixture[]) => Promise<CaseExpectations>;
}

/** Every directory under `dir` (a scenario may hold no valid `meta.json`). */
function scenarioDirs(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
}

/** Scenario directories (ones with `meta.json`). */
function scenarios(dir: string): string[] {
  return scenarioDirs(dir).filter((name) => existsSync(join(dir, name, "meta.json")));
}

/** Version directory names, newest first. */
export function versions(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .flatMap((text) => {
      const parsed = parseAgentVersion(text);
      return parsed === undefined ? [] : [{ text, parsed }];
    })
    .sort((a, b) => compareAgentVersions(b.parsed, a.parsed))
    .map((v) => v.text);
}

/** The version directory of a recording: the `--out` root or the version directory itself. */
function findRecorded(root: string, agent: string): { dir: string } | { error: string } {
  if (scenarios(root).length > 0) return { dir: root };
  const direct = join(root, agent);
  const found = versions(direct);
  if (found[0] !== undefined) return { dir: join(direct, found[0]) };
  if (existsSync(root)) {
    const here = versions(root);
    if (here[0] !== undefined && scenarios(join(root, here[0]!)).length > 0) return { dir: join(root, here[0]!) };
  }
  return { error: `${root} holds no recording (expected <agent>/<version>/<scenario>/ with meta.json)` };
}

/** Loads every scenario; problems are reported, not thrown. */
function loadScenarios(dir: string): { fixtures: Map<string, Fixture>; problems: { scenario: string; error: string }[] } {
  const fixtures = new Map<string, Fixture>();
  const problems: { scenario: string; error: string }[] = [];
  for (const name of scenarios(dir)) {
    const loaded = loadFixture(nodeFs, join(dir, name));
    if (loaded.ok) fixtures.set(name, loaded.value);
    else problems.push({ scenario: name, error: loaded.error });
  }
  return { fixtures, problems };
}

const firstLine = (text: string) => text.split("\n")[0] ?? text;

/** A raw excerpt exercises the decoder alone. There is no recorder script to run on a new release. */
function decoderExcerpt(f: Fixture): boolean {
  return (
    f.expectedItems !== undefined &&
    f.bridge === undefined &&
    f.expectedState === undefined &&
    f.expectedWrites === undefined &&
    f.cast === undefined &&
    f.inputs === undefined &&
    f.screens.length === 0
  );
}

/** The default capability case runner: the adapter's script on the recorded fixtures. */
async function realCases(agent: string, version: string, fixtures: readonly Fixture[]): Promise<CaseExpectations> {
  const module = (await import(`${ROOT}/adapters/${agent}/test/script.ts`)) as { default: (kit: ReturnType<typeof scriptKit>) => Parameters<typeof capabilityCases>[0] };
  const script = module.default(scriptKit(agent, version, [...fixtures]));
  // Compare exactly the release proposed for inclusion. A global opt-in to
  // untested writes would change the negative cases and leave adoption untested.
  const terminal = script.agent.forms.terminal!;
  const current = manifestOf(script.agent, "terminal");
  const manifest = { ...current, tested: [...new Set([...(current.tested ?? []), version])] };
  const candidate = defineAgent({ ...script.agent, ...(terminal.manifest ? { forms: { ...script.agent.forms, terminal: { ...terminal, manifest } } } : { manifest }) });
  const passing: string[] = [];
  const failing: Record<string, string> = {};
  const skipped: Record<string, string> = {};
  for (const testCase of capabilityCases({ ...script, agent: candidate })) {
    const key = caseKey(testCase);
    if (testCase.skip !== undefined) {
      skipped[key] = testCase.skip;
      continue;
    }
    try {
      await testCase.run();
      passing.push(key);
    } catch (error) {
      failing[key] = firstLine(String((error as Error).message ?? error)).slice(0, 200);
    }
  }
  return { version, passing, failing, skipped };
}

/** The version a recording was made with, from its metadata. */
function recordedVersion(dir: string): { version: string; meta: Record<string, unknown>; manifest?: RecordManifest } | { error: string } {
  const names = scenarios(dir);
  if (names.length === 0) return { error: `${dir} holds no scenario` };
  const metas: Record<string, unknown>[] = [];
  for (const name of names) {
    try {
      metas.push(JSON.parse(readFileSync(join(dir, name, "meta.json"), "utf8")) as Record<string, unknown>);
    } catch (error) {
      return { error: `${dir}/${name}/meta.json: ${(error as Error).message}` };
    }
  }
  const version = metas[0]!.agent_version;
  if (typeof version !== "string") return { error: `${dir}: meta.json has no agent_version` };
  if (metas.some((m) => m.agent_version !== version)) return { error: `${dir}: the scenarios disagree about the agent version` };
  let manifest: RecordManifest | undefined;
  const manifestPath = join(dir, "record.json");
  if (existsSync(manifestPath)) {
    try {
      manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as RecordManifest;
    } catch (error) {
      return { error: `${manifestPath}: ${(error as Error).message}` };
    }
  }
  return { version, meta: metas[0]!, ...(manifest === undefined ? {} : { manifest }) };
}

/** Compares the capability cases with what `cases.json` held before. */
function compareCases(baseline: CaseExpectations, now: CaseExpectations, push: (d: Difference) => void, note: (text: string) => void): boolean {
  let same = true;
  const evidence = { side: "recorded" as const, file: "cases.json" };
  for (const key of Object.keys(baseline.failing)) {
    if (now.passing.includes(key)) {
      note(`case now passes: ${key}`);
    } else if (now.skipped[key] !== undefined) {
      same = false;
      push({ scenario: "*", check: "case_skipped", summary: `${key} passed its intended failure and is now skipped: ${now.skipped[key]}`, evidence });
    }
  }
  for (const key of baseline.passing) {
    if (now.failing[key] !== undefined) {
      same = false;
      push({ scenario: "*", check: "case_failed", summary: `${key} now fails: ${now.failing[key]}`, evidence });
    } else if (now.skipped[key] !== undefined) {
      same = false;
      push({ scenario: "*", check: "case_skipped", summary: `${key} now passes but is skipped: ${now.skipped[key]}`, evidence });
    }
  }
  for (const key of Object.keys(baseline.skipped)) {
    if (now.failing[key] !== undefined) {
      same = false;
      push({ scenario: "*", check: "case_failed", summary: `${key} now fails: ${now.failing[key]}`, evidence });
    } else if (now.passing.includes(key)) {
      note(`case now runs and passes: ${key}`);
    }
  }
  if (baseline.version !== now.version) note(`cases.json was written for ${baseline.version}; the case set may have changed since`);
  return same;
}

/** Runs every check and returns the report. */
export async function upgradeCheck(options: UpgradeOptions): Promise<UpgradeReport> {
  const fixturesRoot = options.fixturesRoot ?? join(ROOT, "fixtures");
  const differences: Difference[] = [];
  const notes: string[] = [];
  const checks: UpgradeCheck[] = [];
  const blocked: { check: string; detail: string }[] = [];
  const push = (d: Difference) => differences.push(d);
  const note = (text: string) => notes.push(text);
  const block = (check: string, detail: string) => {
    blocked.push({ check, detail });
  };

  let profile: Awaited<ReturnType<typeof recordProfiles>>[number] | undefined;
  try {
    profile = (await recordProfiles()).find((p) => p.adapter.id === options.agent || p.short === options.agent);
  } catch (error) {
    block("recording profile", `the recording profiles could not be loaded: ${(error as Error).message}`);
  }
  if (profile === undefined && blocked.length === 0) block("recording profile", `no recording profile for ${options.agent} (adapters/<agent>/test/record.ts)`);
  const adapter: AgentDefinition | undefined = profile?.adapter;
  const agent = adapter?.id ?? options.agent;
  const skip = profile?.dialect.skip ?? {};

  const baselineVersions = versions(join(fixturesRoot, agent));
  const baselineVersion = options.baseline ?? baselineVersions[0];
  if (baselineVersion === undefined) block("baseline", `no recording under fixtures/${agent}/`);
  checks.push({ name: "baseline", status: baselineVersion === undefined ? "fail" : "pass", detail: baselineVersion === undefined ? "none" : `fixtures/${agent}/${baselineVersion}` });
  const baselineDir = baselineVersion === undefined ? "" : join(fixturesRoot, agent, baselineVersion);
  const baseline = baselineVersion === undefined ? { fixtures: new Map<string, Fixture>(), problems: [] } : loadScenarios(baselineDir);
  if (baseline.problems.length > 0) block("baseline", `fixtures/${agent}/${baselineVersion}: ${baseline.problems[0]!.scenario}: ${firstLine(baseline.problems[0]!.error)}`);
  if (adapter !== undefined) {
    for (const fixture of baseline.fixtures.values()) {
      const replay = decoderExcerpt(fixture) ? runDecoderGolden(adapter, fixture) : runBridgeReplay(adapter, fixture);
      if (replay.kind === "fail") {
        block("baseline replay", `${fixture.id.scenario} does not replay: ${show(replay.mismatches[0])}`);
        break;
      }
    }
  }

  const found = findRecorded(options.recorded, agent);
  if ("error" in found) block("recording", found.error);
  const recordedDir = "dir" in found ? found.dir : "";
  const recorded = recordedDir === "" ? { version: "", meta: {}, manifest: undefined } : recordedVersion(recordedDir);
  if ("error" in recorded) block("recording", recorded.error);
  const recordedVersionText = "error" in recorded ? "" : recorded.version;
  const recordedMeta: Record<string, unknown> = "error" in recorded ? {} : recorded.meta;
  const manifest = "error" in recorded ? undefined : recorded.manifest;
  const platform = manifest?.platform;
  const recordedAt = manifest?.date;
  const recordedScenarios = recordedDir === "" ? [] : scenarios(recordedDir);
  // Every recorded scenario, loaded once: the comparison and the capability cases both read these.
  const recordedLoaded = new Map<string, ReturnType<typeof loadFixture>>();
  if (recordedDir !== "") for (const name of scenarioDirs(recordedDir)) recordedLoaded.set(name, loadFixture(nodeFs, join(recordedDir, name)));
  checks.push({
    name: "recording",
    status: recordedVersionText === "" ? "fail" : "pass",
    detail: recordedVersionText === "" ? "none" : `${recordedDir}${platform === undefined ? "" : ` (${platform}${recordedAt === undefined ? "" : `, ${recordedAt.slice(0, 10)}`})`}`,
  });

  const recordedParsed = parseAgentVersion(recordedVersionText);
  const baselineParsed = baselineVersion === undefined ? undefined : parseAgentVersion(baselineVersion);
  if (recordedVersionText !== "" && recordedParsed === undefined) block("version", `${recordedVersionText} is not a version`);
  if (recordedParsed !== undefined && baselineParsed !== undefined && recordedParsed.parts[0] !== baselineParsed.parts[0])
    block("version", `the major version changed (${baselineVersion} → ${recordedVersionText}); a person decides what happens next`);

  const status = adapter === undefined || recordedParsed === undefined ? undefined : resolveProfile(adapter, { form: "terminal", agent_version: recordedVersionText }).status;
  const isTested = status === "supported";
  if (adapter !== undefined && status !== undefined) {
    checks.push({ name: "supported range", status: status === "unsupported" ? "fail" : "pass", detail: status });
    if (status === "unsupported") block("supported range", `${recordedVersionText} is outside ${JSON.stringify(manifestOf(adapter, "terminal").supported ?? {})}`);
    checks.push({ name: "tested list", status: "pass", detail: isTested ? `${recordedVersionText} is already in TESTED_VERSIONS` : `${recordedVersionText} is not in TESTED_VERSIONS yet` });
    const smoke = recordedScenarios.includes("prompt-and-answer") || skip["prompt-and-answer"] !== undefined;
    if (!isTested && status === "untested") {
      // The recorder opts into writes for a version inside the supported range; a read-only recording cannot be compared.
      const smokeMeta = join(recordedDir, "prompt-and-answer", "meta.json");
      const writable = existsSync(smokeMeta) && (JSON.parse(readFileSync(smokeMeta, "utf8")) as { config?: { allow_untested_writes?: unknown } }).config?.allow_untested_writes === true;
      checks.push({
        name: "recording is writable",
        status: writable ? "pass" : "fail",
        detail: writable ? "the recording used allow_untested_writes" : "the recording was read-only; re-record it with the recorder (allow_untested_writes)",
      });
      if (!writable) block("recording is writable", "the untested version was recorded read-only, so the write path was not exercised");
    }
    if (!smoke) block("smoke", "prompt-and-answer was not recorded; fix the recording before going on");
  } else if (baselineVersion !== undefined) {
    block("agent", `no adapter for ${options.agent}`);
  }

  // Model: the baseline's model is the one a new recording is made with. `meta.json`'s `model` is for people (the fixture
  // schema does not keep it), so it is read from the file.
  const baselineScenarios = [...baseline.fixtures].filter(([, f]) => !decoderExcerpt(f)).map(([name]) => name);
  const firstBaseline = baselineScenarios[0];
  const baseModel =
    firstBaseline === undefined
      ? undefined
      : (() => {
          try {
            const value = (JSON.parse(readFileSync(join(baselineDir, firstBaseline, "meta.json"), "utf8")) as { model?: unknown }).model;
            return typeof value === "string" ? value : undefined;
          } catch {
            return undefined;
          }
        })();
  const recModel = manifest?.model ?? (recordedMeta.model as string | undefined);
  if (baseModel !== undefined && recModel !== undefined) {
    const same = baseModel === recModel;
    checks.push({ name: "model", status: same ? "pass" : "fail", detail: same ? baseModel : `${recModel} (the baseline used ${baseModel})` });
    if (!same)
      push({
        scenario: "*",
        check: "model_changed",
        summary: `the model differs from the baseline: ${recModel} (baseline ${baseModel})`,
        evidence: { side: "recorded", file: "record.json", detail: recModel },
      });
  }

  // Native records, state, keys and screens, scenario by scenario.
  let compared = 0;
  let missing = 0;
  let replays = true;
  for (const name of baselineScenarios) {
    const before = baseline.fixtures.get(name)!;
    const loadedAfter = recordedDir === "" ? undefined : recordedLoaded.get(name);
    if (loadedAfter !== undefined && !loadedAfter.ok) {
      missing++;
      push({ scenario: name, check: "recording_invalid", summary: loadedAfter.error, evidence: { side: "recorded", file: "meta.json" } });
      continue;
    }
    const after = loadedAfter?.ok === true ? loadedAfter.value : undefined;
    if (after === undefined) {
      const skippedBy = skip[name] ?? manifest?.skipped?.[name];
      if (skippedBy !== undefined) {
        notes.push(`${name}: skipped (${skippedBy})`);
        continue;
      }
      missing++;
      const failure = manifest?.scenarios?.find((s) => s.scenario === name && !s.ok);
      push({
        scenario: name,
        check: failure === undefined ? "recording_missing" : "recording_failed",
        summary: failure === undefined ? "the baseline scenario was not recorded" : `the recording failed: ${failure.detail ?? "no detail"}`,
        evidence: { side: "recorded", file: failure === undefined ? "meta.json" : "record.json", ...(failure === undefined || failure.detail === undefined ? {} : { detail: failure.detail }) },
      });
      continue;
    }
    if (adapter === undefined) continue;
    compared++;
    if (!compareScenario({ adapter, baseline: before, recorded: after, push, note })) replays = false;
  }
  for (const name of recordedScenarios) if (!baseline.fixtures.has(name) && skip[name] === undefined) notes.push(`${name}: recorded, not in the baseline (a scenario the recorder gained?)`);

  checks.push({
    name: "scenarios",
    status: !replays || missing > 0 ? "fail" : "pass",
    detail: `${compared} compared, ${missing} missing, ${baselineScenarios.length} in the baseline${replays ? "" : "; a recording does not replay"}`,
  });

  // Capability cases: only a complete recording says anything about them.
  let casesStatus: UpgradeCheck["status"] = "unavailable";
  let casesDetail = "the adapter has no capability script";
  if (blocked.length > 0) {
    casesDetail = "not run: the run is blocked";
  } else if (missing > 0) {
    casesDetail = `not run: ${missing} baseline scenario(s) are missing`;
  } else {
    const expectationsPath = join(ROOT, "adapters", agent, "test", "cases.json");
    if (!existsSync(join(ROOT, "adapters", agent, "test", "script.ts"))) {
      casesDetail = "adapters/<agent>/test/script.ts is missing";
    } else if (!existsSync(expectationsPath)) {
      casesDetail = "adapters/<agent>/test/cases.json is missing";
    } else {
      try {
        const baselineCases = JSON.parse(readFileSync(expectationsPath, "utf8")) as CaseExpectations;
        const run = options.runCases ?? realCases;
        const recordedFixtures = [...recordedLoaded.values()].flatMap((loaded) => (loaded.ok ? [loaded.value] : []));
        const now = await run(agent, recordedVersionText, recordedFixtures);
        const same = compareCases(baselineCases, now, push, note);
        casesStatus = same ? "pass" : "fail";
        casesDetail = `${now.passing.length} pass, ${Object.keys(now.failing).length} fail, ${Object.keys(now.skipped).length} skipped`;
      } catch (error) {
        casesDetail = `the cases could not run: ${firstLine((error as Error).message)}`;
      }
    }
  }
  checks.push({ name: "capability cases", status: casesStatus, detail: casesDetail });

  // The agent's `--help` options.
  const baselineHelpPath = baselineDir === "" ? "" : join(baselineDir, "help.txt");
  const recordedHelpPath = recordedDir === "" ? "" : join(recordedDir, "help.txt");
  if (baselineDir !== "" && recordedDir !== "" && existsSync(baselineHelpPath) && existsSync(recordedHelpPath)) {
    const before = new Set(helpFlags(readFileSync(baselineHelpPath, "utf8")));
    const after = new Set(helpFlags(readFileSync(recordedHelpPath, "utf8")));
    for (const flag of after)
      if (!before.has(flag)) push({ scenario: "*", check: "help_option_added", summary: `${flag} is new in --help`, evidence: { side: "recorded", file: "help.txt", detail: flag } });
    for (const flag of before)
      if (!after.has(flag)) push({ scenario: "*", check: "help_option_removed", summary: `${flag} is gone from --help`, evidence: { side: "baseline", file: "help.txt", detail: flag } });
    checks.push({ name: "--help options", status: "pass", detail: `${before.size} → ${after.size}` });
  } else {
    checks.push({ name: "--help options", status: "unavailable", detail: "help.txt is not in both recordings (the recorder writes it with each new recording)" });
  }

  // Missing recordings other than the smoke one fail the run only as differences.
  const verdict: UpgradeReport["verdict"] = blocked.length > 0 ? "blocked" : differences.length > 0 ? "needs_review" : "clean";
  const next: string[] = [];
  if (verdict === "blocked") {
    next.push("resolve the blocking checks; nothing was compared");
  } else if (verdict === "needs_review") {
    next.push("re-record the flagged scenario once and compare again (at most once); a difference that stays is a behavior change to judge");
    next.push("if the behavior changed, fix the decoder, screen rules or adapter and re-run the baseline replays; otherwise add the version");
  } else {
    if (isTested) next.push(`nothing to do: ${recordedVersionText} is already in TESTED_VERSIONS`);
    else {
      next.push(`add "${recordedVersionText}" to TESTED_VERSIONS in adapters/${agent}/src/index.ts`);
      next.push("do not commit the recording; record the verification as the upgrade SOP says");
    }
  }

  return {
    agent,
    baseline_version: baselineVersion ?? "",
    baseline_dir: baselineDir,
    recorded_version: recordedVersionText,
    recorded_dir: recordedDir,
    ...(platform === undefined ? {} : { platform }),
    ...(recordedAt === undefined ? {} : { recorded_at: recordedAt }),
    ...(recModel === undefined ? {} : { model: recModel }),
    verdict,
    blocked,
    checks,
    differences,
    notes,
    counts: { baseline_scenarios: baselineScenarios.length, recorded_scenarios: recordedScenarios.length, compared, differences: differences.length },
    next,
  };
}
