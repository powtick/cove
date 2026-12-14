// The recording profiles of the real agents (adapters/<agent>/test/record.ts):
// found by the recorder, under names of their own, naming only standard
// scenarios and hook events their sessions have.
import { expect, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { recordProfiles } from "../src/record/profiles.js";
import { SCENARIOS, scenariosFor } from "../src/record/scenarios.js";

const ADAPTERS = join(import.meta.dir, "..", "..", "..", "adapters");

test("every recording profile names standard scenarios and its own hook events", async () => {
  const profiles = await recordProfiles();
  const withProfile = readdirSync(ADAPTERS, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith("_") && existsSync(join(ADAPTERS, e.name, "test", "record.ts")))
    .map((e) => e.name);
  expect(profiles.map((p) => p.adapter.id).sort()).toEqual(withProfile.sort());
  expect(new Set(profiles.map((p) => p.short)).size).toBe(profiles.length);
  for (const p of profiles) {
    const names = scenariosFor(p);
    const custom = p.scenarios ?? [];
    expect(new Set(custom.map((s) => s.name)).size).toBe(custom.length);
    for (const scenario of custom) expect(names.get(scenario.name)).toBe(scenario);
    for (const scenario of SCENARIOS) expect(names.has(scenario.name)).toBe(true);
    const { skip, upgrade, permissions, hooks } = p.dialect;
    for (const name of [...Object.keys(skip ?? {}), ...(upgrade ?? []), ...Object.keys(permissions ?? {})]) expect([p.short, names.has(name)]).toEqual([p.short, true]);
    for (const event of [...hooks.prompt, hooks.stop, hooks.tool, ...(hooks.compacted ? [hooks.compacted] : []), ...(hooks.notification ? [hooks.notification] : [])])
      expect(p.hookEvents).toContain(event);
    // A scenario nobody can record is skipped with a reason, not attempted.
    expect(skip?.["usage-limit"]).toBeTruthy();
    // Handing a held request back needs an agent whose permission requests can be held.
    if (!p.adapter.forms.terminal?.sources.hooks?.holdBudgetMs) expect(skip?.["permission-release"]).toBeTruthy();
  }
});
