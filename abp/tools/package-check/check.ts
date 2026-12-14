/**
 * `bun run check:packages`: the rules AGENTS.md sets for package code, checked
 * on every package of the repository (see rules.ts). Exits with 1 when
 * anything breaks them.
 */
import { join } from "node:path";

import { checkWorkspace } from "./workspace.js";

const report = checkWorkspace(join(import.meta.dir, "..", ".."));
for (const p of report.problems) console.error(`${p.path}${p.line > 0 ? `:${p.line}` : ""}: ${p.message}`);
if (report.problems.length > 0) {
  console.error(`check:packages: ${report.problems.length} problems in ${report.packages} packages`);
  process.exit(1);
}
console.log(`check:packages: ${report.packages} packages, ${report.files} source files: no Node or Bun module, no I/O, clock or randomness, layering and dependencies as declared`);
