/**
 * Runs the capability cases on every real agent's recordings (through its
 * fixture-driven script, `adapters/<agent>/test/script.ts`) and writes
 * `adapters/<agent>/test/cases.json`: which cases pass, which fail and the
 * first line of why, and which are skipped and why.
 *
 *   bun tools/fixtures/agent-cases.ts
 */
import { writeFileSync } from "node:fs";

import { agentScripts, type CaseExpectations, caseKey } from "@agent-bridge/conformance";

import { nodeFs, ROOT } from "./node-fs.js";

for (const entry of await agentScripts({ root: ROOT, fs: nodeFs, importScript: (path) => import(path) })) {
  const failing: Record<string, string> = {};
  const passing: string[] = [];
  const skipped: Record<string, string> = {};
  for (const c of entry.cases) {
    const key = caseKey(c);
    if (c.skip !== undefined) {
      skipped[key] = c.skip;
      continue;
    }
    try {
      await c.run();
      passing.push(key);
    } catch (error) {
      failing[key] = String((error as Error).message ?? error)
        .split("\n")[0]!
        .slice(0, 200);
    }
  }
  const out: CaseExpectations = { version: entry.version, failing, passing, skipped };
  writeFileSync(entry.expectationsPath, `${JSON.stringify(out, null, 2)}\n`);
  console.log(`${entry.dir} ${entry.version}: ${passing.length} pass, ${Object.keys(failing).length} fail, ${Object.keys(skipped).length} skipped`);
}
