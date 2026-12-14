import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { makeT } from "../../design/strings/format.js";
import strings from "../src/shared/strings.json";

interface CatalogEntry {
  extractionState?: string;
  localizations: Record<string, { stringUnit: { value: string } }>;
}

const catalog: Record<string, CatalogEntry> = JSON.parse(readFileSync(new URL("../../apple/App/Localizable.xcstrings", import.meta.url), "utf8")).strings;

function translated(key: string, locale = "zh-Hans"): string {
  return catalog[key]!.localizations[locale]!.stringUnit.value;
}

test("Swift lookup keys keep their argument types and order when translated from desktop slots", () => {
  const args = { agent: "A", machine: "B" };
  const key = "%@ is not installed on %@";
  expect(makeT(strings.en)("newSession.notInstalled", args)).toBe("A is not installed on B");
  expect(translated(key)).toBe(strings.zh.newSession.notInstalled.replace("{machine}", "%2$@").replace("{agent}", "%1$@"));
  expect(translated(key).replace("%1$@", args.agent).replace("%2$@", args.machine)).toBe(makeT(strings.zh)("newSession.notInstalled", args));
  expect(translated("%lld cores")).toBe(strings.zh.devices.cores.replace("{n}", "%lld"));
});

test("symbolic Swift keys and APNs loc-keys retain explicit English and Chinese translations", () => {
  expect(translated("agent.finished", "en")).toBe(strings.en.background.wake.agentDone.replace("{name}", "%@"));
  expect(translated("agent.finished")).toBe(strings.zh.background.wake.agentDone.replace("{name}", "%@"));
  expect(translated("COVE_PUSH_PENDING")).toBe(strings.zh.nav.domainStates.needs_you);
  for (const kind of ["PENDING", "DONE", "ERROR"]) {
    const key = `COVE_PUSH_${kind}`;
    expect(catalog[key]?.extractionState).toBe("manual");
    expect(translated(key, "en").length).toBeGreaterThan(0);
    expect(translated(key).length).toBeGreaterThan(0);
  }
});
