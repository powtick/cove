import { expect, test } from "bun:test";

import { type AgentVersion, compareAgentVersions, defineAgent, formatAgentVersion, manifestStatus, nullDecoder, parseAgentVersion, resolveProfile } from "../src/index.js";

const v = (s: string): AgentVersion => {
  const parsed = parseAgentVersion(s);
  if (!parsed) throw new Error(`bad version ${s}`);
  return parsed;
};

test("versions compare numerically", () => {
  expect(compareAgentVersions(v("1.10.0"), v("1.9.9"))).toBeGreaterThan(0);
  expect(compareAgentVersions(v("1.2"), v("1.2.0"))).toBe(0);
  expect(compareAgentVersions(v("1.2.0-beta"), v("1.2.0"))).toBeLessThan(0);
  expect(compareAgentVersions(v("1.2.0-alpha"), v("1.2.0-beta"))).toBeLessThan(0);
  expect(formatAgentVersion(v("v2.0.1+build5"))).toBe("2.0.1");
  expect(parseAgentVersion("1.x")).toBeUndefined();
  expect(parseAgentVersion("1.2-")).toBeUndefined();
});

test("manifest status", () => {
  const manifest = { supported: { min: "1.0.0", below: "2.0.0" }, tested: ["1.4.2"] };
  expect(manifestStatus(manifest, "1.4.2")).toBe("supported");
  expect(manifestStatus(manifest, "1.5.0")).toBe("untested");
  expect(manifestStatus(manifest, undefined)).toBe("untested");
  expect(manifestStatus(manifest, "2.0.0")).toBe("unsupported");
  expect(manifestStatus(manifest, "0.9")).toBe("unsupported");
  expect(manifestStatus({}, "1.0.0")).toBe("unsupported");
  expect(manifestStatus({ supported: { min: "bogus" } }, "1.0.0")).toBe("unsupported");
});

test("resolveProfile allowUntestedWrites enables writes only for known versions in supported range", () => {
  const agent = defineAgent({
    id: "demo",
    name: "Demo",
    manifest: { supported: { min: "1.0.0", below: "2.0.0" }, tested: ["1.4.2"] },
    capabilities: {
      "terminal.view@1": { requires: ["terminal.read"] },
      "terminal.input@1": { requires: ["terminal.write"] },
      "session.prompt@1": { requires: ["terminal.write", "input:prompt"] },
    },
    forms: {
      terminal: {
        version: { from: "launch" },
        sources: {},
        decoder: () => nullDecoder("1.0.0"),
        input: { prompt: () => ({ step: () => ({ type: "done" }) }) },
        terminal: { answer: {} },
      },
    },
  });
  const baseFacts = { form: "terminal" as const, terminal_readable: true, terminal_writable: true };

  // Default: untested version stays read-only.
  const defaultUntested = resolveProfile(agent, { ...baseFacts, agent_version: "1.5.0" });
  expect(defaultUntested.status).toBe("untested");
  expect(defaultUntested.capabilities["session.prompt@1"]).toBeUndefined();
  expect(defaultUntested.withheld.find((w) => w.capability === "session.prompt@1")?.reasons).toEqual(["untested_version"]);
  expect(defaultUntested.capabilities["terminal.input@1"]).toBeUndefined();

  // Opt-in allowUntestedWrites: known version in supported range keeps writes while reporting untested.
  const allowed = resolveProfile(agent, { ...baseFacts, agent_version: "1.5.0" }, { allowUntestedWrites: true });
  expect(allowed.status).toBe("untested");
  expect(allowed.capabilities["session.prompt@1"]).toEqual({});
  expect(allowed.capabilities["terminal.input@1"]).toEqual({});
  expect(allowed.diagnostics.some((d) => d.code === "untested_version")).toBe(true);

  // An unknown version stays read-only under either policy.
  for (const allowUntestedWrites of [false, true]) {
    const unknown = resolveProfile(agent, baseFacts, { allowUntestedWrites });
    expect(unknown.status).toBe("untested");
    expect(unknown.capabilities["session.prompt@1"]).toBeUndefined();
    expect(unknown.withheld.find((w) => w.capability === "session.prompt@1")?.reasons).toEqual(["version_unknown"]);
    expect(unknown.diagnostics.some((d) => d.code === "version_unknown")).toBe(true);
  }
  const unsupported = resolveProfile(agent, { ...baseFacts, agent_version: "2.0.0" }, { allowUntestedWrites: true });
  expect(unsupported.status).toBe("unsupported");
  expect(unsupported.capabilities["session.prompt@1"]).toBeUndefined();
  expect(unsupported.withheld.find((w) => w.capability === "session.prompt@1")?.reasons).toEqual(["unsupported_version"]);
});
