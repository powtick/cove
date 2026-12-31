// The upgrade comparison on recordings that already exist: a copy of the
// baseline is "the same version recorded again", a copy with a scenario or a
// field removed is "a difference", and a copy without the smoke scenario is
// "could not be recorded". No agent runs.
import { expect, onTestFinished, test } from "bun:test";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { blankSession, type CaseExpectations, emptySnapshot } from "@agent-bridge/conformance";

import { ROOT } from "./node-fs.js";
import { upgradeCheck, versions } from "./upgrade/check.js";
import { screenShapeOf, stateShape } from "./upgrade/shape.js";

const AGENT = "claude-code";
/** The newest fixture set, as the SOP keeps one and deletes the one it replaces. */
const BASELINE = versions(join(ROOT, "fixtures", AGENT))[0]!;
const REPO_FIXTURES = join(ROOT, "fixtures", AGENT, BASELINE);

/** The next patch version (`2.1.322` → `2.1.323`), inside the supported range. */
function nextPatch(version: string): string {
  const parts = version
    .split("-")[0]!
    .split(".")
    .map((part) => Number(part));
  parts[parts.length - 1] = (parts[parts.length - 1] ?? 0) + 1;
  return parts.join(".");
}

const VERSION = nextPatch(BASELINE);

const baselineCases = JSON.parse(readFileSync(join(ROOT, "adapters", AGENT, "test", "cases.json"), "utf8")) as CaseExpectations;

/** A case runner that gives the baseline's outcome back (the cases themselves are covered by `bun test`). */
const sameCases = (_agent: string, version: string) => Promise.resolve({ ...baselineCases, version } as CaseExpectations);

/** Rewrites every scenario's `meta.json`. */
function editMetas(recorded: string, edit: (meta: { agent_version: string; model?: string; config?: Record<string, unknown> }, scenario: string) => void): void {
  for (const entry of readdirSync(recorded, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const path = join(recorded, entry.name, "meta.json");
    const meta = JSON.parse(readFileSync(path, "utf8")) as { agent_version: string; model?: string; config?: Record<string, unknown> };
    edit(meta, entry.name);
    writeFileSync(path, `${JSON.stringify(meta, null, 2)}\n`);
  }
}

/** A fixtures root with the baseline, and a recording of the next patch version made from it, outside that root. */
function setup(...additional: string[]): { fixtures: string; baseline: string; recorded: string } {
  const root = mkdtempSync(join(tmpdir(), "abp-upgrade-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const fixtures = join(root, "fixtures");
  const baseline = join(fixtures, AGENT, BASELINE);
  const recorded = join(root, "recorded", AGENT, VERSION);
  const scenarios = ["prompt-and-answer", ...additional];
  for (const scenario of scenarios) {
    const source = join(REPO_FIXTURES, scenario);
    cpSync(source, join(baseline, scenario), { recursive: true });
    // A fresh recording has no expected decoder results.
    cpSync(source, join(recorded, scenario), {
      recursive: true,
      filter: (path) => !["expected.items.jsonl", "expected.state.json"].includes(basename(path)),
    });
  }
  editMetas(recorded, (meta) => {
    meta.agent_version = VERSION;
    meta.config = { ...meta.config, allow_untested_writes: true };
  });
  // The bridge in the new recording saw the new version.
  for (const scenario of scenarios) {
    const bridge = join(recorded, scenario, "bridge.jsonl");
    if (!existsSync(bridge)) continue;
    const lines = readFileSync(bridge, "utf8")
      .split("\n")
      .map((line) => {
        if (line.trim() === "") return line;
        const input = JSON.parse(line) as { type?: string; spec?: { agent_version?: string } };
        if (input.type !== "open_session" || input.spec?.agent_version === undefined) return line;
        input.spec.agent_version = VERSION;
        return JSON.stringify(input);
      });
    writeFileSync(bridge, lines.join("\n"));
  }
  return { fixtures, baseline, recorded };
}

/** Removes a field from the config of every scenario. */
function withoutWritable(recorded: string): void {
  editMetas(recorded, (meta) => {
    if (meta.config !== undefined) delete meta.config.allow_untested_writes;
  });
}

test("the same recording twice is clean, and the next step is the version list", async () => {
  const { fixtures, baseline, recorded } = setup("tool-call");
  expect(readdirSync(baseline).sort()).toEqual(["prompt-and-answer", "tool-call"]);
  const report = await upgradeCheck({ agent: AGENT, recorded, fixturesRoot: fixtures, runCases: sameCases });
  expect(report.verdict).toBe("clean");
  expect(report.differences).toEqual([]);
  expect(report.counts.compared).toBe(report.counts.baseline_scenarios);
  expect(report.next.join("\n")).toContain(`add "${VERSION}" to TESTED_VERSIONS`);
});

test("decoder excerpts must replay but are not scenarios the recorder has to reproduce", async () => {
  const { fixtures, baseline, recorded } = setup();
  const excerpt = join(baseline, "excerpt");
  cpSync(join(baseline, "prompt-and-answer"), excerpt, {
    recursive: true,
    filter: (path) => ["prompt-and-answer", "meta.json", "raw.jsonl", "expected.items.jsonl"].includes(basename(path)),
  });
  const check = () => upgradeCheck({ agent: AGENT, recorded, fixturesRoot: fixtures, runCases: sameCases });
  const report = await check();
  expect(report.verdict).toBe("clean");
  expect(report.counts.baseline_scenarios).toBe(1);
  writeFileSync(join(excerpt, "expected.items.jsonl"), "");
  expect((await check()).blocked.map((b) => b.check)).toContain("baseline replay");
});

test("a missing scenario is listed with what the recording said, for review", async () => {
  const { fixtures, recorded } = setup("tool-call");
  rmSync(join(recorded, "tool-call"), { recursive: true, force: true });
  const report = await upgradeCheck({ agent: AGENT, recorded, fixturesRoot: fixtures, runCases: sameCases });
  expect(report.verdict).toBe("needs_review");
  expect(report.differences).toContainEqual(expect.objectContaining({ scenario: "tool-call", check: "recording_missing" }));
  expect(report.checks.find((c) => c.name === "capability cases")?.status).toBe("unavailable");
});

test("a recording without prompt-and-answer is blocked before anything is compared", async () => {
  const { fixtures, recorded } = setup("tool-call");
  rmSync(join(recorded, "prompt-and-answer"), { recursive: true, force: true });
  const report = await upgradeCheck({ agent: AGENT, recorded, fixturesRoot: fixtures, runCases: sameCases });
  expect(report.verdict).toBe("blocked");
  expect(report.blocked.map((b) => b.check)).toContain("smoke");
});

test("a new --help option and a new record field are differences with their places", async () => {
  const { fixtures, baseline, recorded } = setup();
  writeFileSync(join(baseline, "help.txt"), "Options:\n  --old, -o  keep this\n");
  writeFileSync(join(recorded, "help.txt"), "Options:\n  --new, -n  a new option\n");
  // A field the baseline never wrote, in one transcript record.
  const rawPath = join(recorded, "prompt-and-answer", "raw.jsonl");
  const lines = readFileSync(rawPath, "utf8").split("\n");
  const index = lines.findIndex((line) => line.includes('"channel":"transcript"'));
  expect(index).toBeGreaterThanOrEqual(0);
  const record = JSON.parse(lines[index]!) as { data: { text: string } };
  record.data.text = JSON.stringify({ ...(JSON.parse(record.data.text) as Record<string, unknown>), abp_probe: true });
  lines[index] = JSON.stringify(record);
  writeFileSync(rawPath, lines.join("\n"));

  const report = await upgradeCheck({ agent: AGENT, recorded, fixturesRoot: fixtures, runCases: sameCases });
  expect(report.verdict).toBe("needs_review");
  expect(report.differences.some((d) => d.check === "help_option_added" && d.evidence.detail === "--new")).toBe(true);
  expect(report.differences.some((d) => d.check === "help_option_removed" && d.evidence.detail === "--old")).toBe(true);
  expect(report.differences.some((d) => d.check === "native_record_field" && d.summary.includes("abp_probe"))).toBe(true);
});

test("a capability case that fails now is a difference", async () => {
  const { fixtures, recorded } = setup();
  const key = baselineCases.passing[0]!;
  const runCases = (_agent: string, version: string) =>
    Promise.resolve({
      version,
      passing: baselineCases.passing.filter((k) => k !== key),
      failing: { ...baselineCases.failing, [key]: "failed on the new recording" },
      skipped: baselineCases.skipped,
    } as CaseExpectations);
  const report = await upgradeCheck({ agent: AGENT, recorded, fixturesRoot: fixtures, runCases });
  expect(report.verdict).toBe("needs_review");
  expect(report.differences.some((d) => d.check === "case_failed" && d.summary.includes(key))).toBe(true);
});

test("a recording of an untested version that was made read-only is blocked", async () => {
  const { fixtures, recorded } = setup();
  withoutWritable(recorded);
  const report = await upgradeCheck({ agent: AGENT, recorded, fixturesRoot: fixtures, runCases: sameCases });
  expect(report.verdict).toBe("blocked");
  expect(report.blocked.map((b) => b.check)).toContain("recording is writable");
});

test("a major version change asks a person", async () => {
  const { fixtures, recorded } = setup();
  editMetas(recorded, (meta) => {
    meta.agent_version = "3.0.0";
  });
  const report = await upgradeCheck({ agent: AGENT, recorded, fixturesRoot: fixtures, runCases: sameCases });
  expect(report.verdict).toBe("blocked");
  expect(report.blocked.map((b) => b.check)).toContain("version");
});

test("a recording made with another model is a difference", async () => {
  const { fixtures, recorded } = setup();
  editMetas(recorded, (meta) => {
    meta.model = "another-model";
  });
  const report = await upgradeCheck({ agent: AGENT, recorded, fixturesRoot: fixtures, runCases: sameCases });
  expect(report.verdict).toBe("needs_review");
  expect(report.differences.some((d) => d.check === "model_changed")).toBe(true);
});

test("a failed scenario named in record.json is reported with its reason", async () => {
  const { fixtures, recorded } = setup("tool-call");
  rmSync(join(recorded, "tool-call"), { recursive: true, force: true });
  writeFileSync(
    join(recorded, "record.json"),
    `${JSON.stringify({ agent: AGENT, version: VERSION, scenarios: [{ scenario: "tool-call", ok: false, detail: "the agent exited with 1" }] }, null, 2)}\n`,
  );
  const report = await upgradeCheck({ agent: AGENT, recorded, fixturesRoot: fixtures, runCases: sameCases });
  expect(report.verdict).toBe("needs_review");
  expect(report.differences).toContainEqual(expect.objectContaining({ scenario: "tool-call", check: "recording_failed" }));
  expect(report.differences.find((d) => d.check === "recording_failed")?.summary).toContain("the agent exited with 1");
});

test("a recording with a broken meta.json is blocked, not thrown", async () => {
  const { fixtures, recorded } = setup();
  writeFileSync(join(recorded, "prompt-and-answer", "meta.json"), "{not json");
  const report = await upgradeCheck({ agent: AGENT, recorded, fixturesRoot: fixtures, runCases: sameCases });
  expect(report.verdict).toBe("blocked");
  expect(report.blocked.map((b) => b.check)).toContain("recording");
});

test("a scenario directory whose files cannot be loaded is a difference", async () => {
  const { fixtures, recorded } = setup("tool-call");
  rmSync(join(recorded, "tool-call", "raw.jsonl"));
  const report = await upgradeCheck({ agent: AGENT, recorded, fixturesRoot: fixtures, runCases: sameCases });
  expect(report.verdict).toBe("needs_review");
  expect(report.differences.some((d) => d.check === "recording_invalid" && d.scenario === "tool-call")).toBe(true);
});

test("a new hook event and payload field are differences with their line", async () => {
  const { fixtures, recorded } = setup();
  const raw = join(recorded, "prompt-and-answer", "raw.jsonl");
  const lines = readFileSync(raw, "utf8").trimEnd().split("\n");
  const hook = JSON.parse(lines.find((line) => line.includes('"channel":"hook"'))!) as { seq: number; label: string; data: { text: string } };
  hook.label = "AbpProbe";
  hook.seq = Math.max(...lines.map((line) => (JSON.parse(line) as { seq: number }).seq)) + 1;
  hook.data.text = JSON.stringify({ ...(JSON.parse(hook.data.text) as Record<string, unknown>), abp_probe: true });
  writeFileSync(raw, `${[...lines, JSON.stringify(hook)].join("\n")}\n`);

  const report = await upgradeCheck({ agent: AGENT, recorded, fixturesRoot: fixtures, runCases: sameCases });
  expect(report.verdict).toBe("needs_review");
  expect(report.differences.some((d) => d.check === "hook_event" && d.summary.includes("AbpProbe"))).toBe(true);
  expect(report.differences.some((d) => d.check === "hook_field" && d.summary.includes("AbpProbe.abp_probe"))).toBe(true);
});

test("the state shape ignores unknown and untested versions but keeps other withheld reasons", () => {
  const session = blankSession("s", "terminal", { id: AGENT, support: "untested" });
  const shape = (...reasons: string[]) => stateShape(emptySnapshot({ ...session, withheld: [{ capability: "session.prompt@1", reasons }] }));
  const external = shape("external_session");
  expect(shape("external_session", "version_unknown")).toEqual(external);
  expect(shape("external_session", "untested_version")).toEqual(external);
  expect(shape("external_session", "unsupported_version")).not.toEqual(external);
  expect(shape("version_unknown")).not.toEqual(external);
});

test("a changed tool name in the records is a state shape difference", async () => {
  const { fixtures, recorded } = setup("tool-call");
  // The untested version's session loses its writes when the recorder did not opt into them: a different final state.
  editMetas(recorded, (meta, scenario) => {
    if (scenario === "tool-call" && meta.config !== undefined) meta.config.allow_untested_writes = false;
  });
  const report = await upgradeCheck({ agent: AGENT, recorded, fixturesRoot: fixtures, runCases: sameCases });
  expect(report.verdict).toBe("needs_review");
  expect(report.differences.some((d) => d.check === "state_shape" && d.summary.includes("capabilities"))).toBe(true);
});

test("different keys typed into the agent are a difference", async () => {
  const { fixtures, recorded } = setup("create-session");
  const bridge = join(recorded, "create-session", "bridge.jsonl");
  const lines = readFileSync(bridge, "utf8").trimEnd().split("\n");
  let changed = false;
  for (let index = 0; index < lines.length; index++) {
    const input = JSON.parse(lines[index]!) as { type: string; bytes?: string };
    if (input.type !== "client_bytes" || input.bytes === undefined) continue;
    const frame = Buffer.from(input.bytes, "base64").toString("latin1");
    if (!frame.includes("session/create")) continue;
    // Same length, so the frame header needs no change.
    input.bytes = Buffer.from(frame.replace("created", "createz"), "latin1").toString("base64");
    lines[index] = JSON.stringify(input);
    changed = true;
    break;
  }
  expect(changed).toBe(true);
  writeFileSync(bridge, `${lines.join("\n")}\n`);

  const report = await upgradeCheck({ agent: AGENT, recorded, fixturesRoot: fixtures, runCases: sameCases });
  expect(report.verdict).toBe("needs_review");
  expect(report.differences.some((d) => d.check === "agent_keys" && d.summary.includes("createz"))).toBe(true);
});

test("a changed dialog option is a screen shape difference", async () => {
  const { fixtures, baseline, recorded } = setup();
  const relative = join("prompt-and-answer", "screens", "002-dialog.json");
  const original = readFileSync(join(REPO_FIXTURES, "permission-allow", "screens", "002-dialog.json"), "utf8");
  writeFileSync(join(baseline, relative), original);
  const path = join(recorded, relative);
  const screen = JSON.parse(original) as { lines: string[] };
  screen.lines = screen.lines.map((line) => line.replaceAll("Yes", "Sure"));
  writeFileSync(path, JSON.stringify(screen));
  const report = await upgradeCheck({ agent: AGENT, recorded, fixturesRoot: fixtures, runCases: sameCases });
  expect(report.verdict).toBe("needs_review");
  expect(report.differences.some((d) => d.check === "screen_shape" && d.evidence.snapshot === "002-dialog.json")).toBe(true);
});

test("a screen state with nothing to read is not recognized", () => {
  expect(screenShapeOf({}).recognized).toBe(false);
  expect(screenShapeOf({ input: { ready: false } }).recognized).toBe(true);
});

test("a record the decoder cannot parse is a diagnostic difference", async () => {
  const { fixtures, recorded } = setup();
  const raw = join(recorded, "prompt-and-answer", "raw.jsonl");
  const lines = readFileSync(raw, "utf8").trimEnd().split("\n");
  const index = lines.findIndex((line) => line.includes('"channel":"transcript"'));
  const record = JSON.parse(lines[index]!) as { data: { text: string } };
  record.data.text = "not json";
  lines[index] = JSON.stringify(record);
  writeFileSync(raw, `${lines.join("\n")}\n`);
  const report = await upgradeCheck({ agent: AGENT, recorded, fixturesRoot: fixtures, runCases: sameCases });
  expect(report.verdict).toBe("needs_review");
  expect(report.differences.some((d) => d.check === "decode_diagnostic" && d.summary.includes("not JSON"))).toBe(true);
});

// Replays 22 recordings, about five seconds of work: Bun's default limit.
test("a candidate exercises its write path without opting other versions into writes", async () => {
  const { fixtures, recorded } = setup(
    "tool-call",
    "attach-image",
    "external-session",
    "interrupt",
    "local-typing",
    "steer-while-working",
    "question",
    "plan-approval",
    "mcp-form",
    "permission-allow",
    "permission-deny",
    "startup-dialog",
    "todo-update",
    "background-multiple",
    "background-wake",
    "background-wake-mid-turn",
    "background-stop",
    "monitor-expire",
    "monitor-stop",
    "subagent-nested",
    "subagent-message",
    "subagent-stop",
  );
  const report = await upgradeCheck({ agent: AGENT, recorded, fixturesRoot: fixtures });
  expect(report.checks.find((check) => check.name === "capability cases")?.status).toBe("pass");
  expect(report.differences.filter((d) => d.check === "case_failed")).toEqual([]);
}, 30_000);
