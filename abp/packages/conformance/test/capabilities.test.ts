import { describe, expect, test } from "bun:test";

import { defineAgent, resolveProfile } from "@agent-bridge/adapter";
import { capabilityCases, echoScript } from "../src/index.js";

describe("capability suites on echo", () => {
  for (const c of capabilityCases(echoScript)) {
    if (c.skip !== undefined) {
      test.skip(`${c.card}: ${c.title} (${c.skip})`, () => undefined);
      continue;
    }
    test(`${c.card}: ${c.title}`, async () => {
      await c.run();
      expect(true).toBe(true);
    });
  }
});

test("a tested release can fall outside one card's version range", () => {
  const agent = defineAgent({
    ...echoScript.agent,
    manifest: { supported: { min: "1.0.0", below: "2.0.0" }, tested: ["1.0.0", "1.1.0"] },
    capabilities: { ...echoScript.agent.capabilities, "session.prompt@1": { requires: ["terminal.write"], versions: { below: "1.1.0" } } },
  });
  const prompt = (version: string) => capabilityCases({ ...echoScript, agent, version }).find((c) => c.card === "session.prompt@1")!;
  expect(prompt("1.0.0").skip).toBeUndefined();
  expect(prompt("1.1.0").skip).toContain("1.1.0");
  const profile = resolveProfile(agent, { form: "terminal", terminal_readable: true, terminal_writable: true, agent_version: "1.1.0" });
  expect(profile.status).toBe("supported");
  expect(profile.withheld.find((w) => w.capability === "session.prompt@1")?.reasons).toEqual(["untested_version"]);
});
