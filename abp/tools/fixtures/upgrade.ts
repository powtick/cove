#!/usr/bin/env bun
// `bun run upgrade-check <agent> --recorded <dir>`: compares a new version's
// recording with the fixture baseline and writes a machine-readable report
// and a Markdown summary. See adapters/UPGRADING.md for the whole process.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { upgradeCheck } from "./upgrade/check.js";
import { markdown } from "./upgrade/report.js";

const USAGE = `Usage: bun run upgrade-check <agent> --recorded <dir> [options]

Compares a recording of a new agent version (bun run record <agent> --out
<dir>) with fixtures/<agent>/<baseline>/ and says whether it is clean,
needs review, or blocked. Writes upgrade-report.json and upgrade-report.md.

Options:
  --recorded <dir>   the recording (the --out directory, or its <agent>/<version> directory)
  --baseline <ver>   the fixture version to compare with (default: the newest)
  --fixtures <dir>   fixtures root (default fixtures/)
  --out <dir>        where the reports go (default: upgrade-reports/<agent>-<version> next to the recording)

Exit codes: 0 clean, 1 needs review, 2 blocked.
`;

function fail(message: string): never {
  process.stderr.write(`upgrade-check: ${message}\n`);
  process.exit(2);
}

const argv = process.argv.slice(2);
const options: { agent?: string; recorded?: string; baseline?: string; fixtures?: string; out?: string } = {};
for (let i = 0; i < argv.length; i++) {
  const arg = argv[i]!;
  const value = () => argv[++i] ?? fail(`${arg} needs a value`);
  if (arg === "--recorded") options.recorded = value();
  else if (arg === "--baseline") options.baseline = value();
  else if (arg === "--fixtures") options.fixtures = value();
  else if (arg === "--out") options.out = value();
  else if (arg === "-h" || arg === "--help") {
    process.stdout.write(USAGE);
    process.exit(0);
  } else if (arg.startsWith("-")) fail(`unknown option ${arg}`);
  else if (options.agent === undefined) options.agent = arg;
  else fail(`unexpected argument ${arg}`);
}
if (options.agent === undefined) fail("name an agent");
if (options.recorded === undefined) fail("--recorded <dir> is required");

const report = await upgradeCheck({
  agent: options.agent,
  recorded: resolve(options.recorded),
  ...(options.baseline === undefined ? {} : { baseline: options.baseline }),
  ...(options.fixtures === undefined ? {} : { fixturesRoot: resolve(options.fixtures) }),
});
// Reports stay outside the version directory: that directory may become the committed baseline.
const base = report.recorded_dir === "" ? dirname(resolve(options.recorded)) : dirname(report.recorded_dir);
const out = resolve(options.out ?? join(base, "upgrade-reports", `${report.agent}-${report.recorded_version === "" ? "blocked" : report.recorded_version}`));
mkdirSync(out, { recursive: true });
const jsonPath = join(out, "upgrade-report.json");
const mdPath = join(out, "upgrade-report.md");
writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`);
writeFileSync(mdPath, markdown(report));
process.stdout.write(`${report.agent} ${report.baseline_version} → ${report.recorded_version}: ${report.verdict} (${report.differences.length} difference(s))\n`);
for (const blocked of report.blocked) process.stdout.write(`  blocked: ${blocked.check}: ${blocked.detail}\n`);
process.stdout.write(`  report: ${jsonPath}\n  summary: ${mdPath}\n`);
process.exit(report.verdict === "clean" ? 0 : report.verdict === "needs_review" ? 1 : 2);
