import { describe, expect, test } from "bun:test";
import type { Snapshot } from "../../design/fixtures/attention.js";
import { currentDomain, domainOfSession, isUsable, onlyDomain } from "../../design/fixtures/domains.js";
import sampleJson from "../../design/fixtures/sample.json";
import worstJson from "../../design/fixtures/worst.json";

const sample = sampleJson as Snapshot;
const worst = worstJson as Snapshot;

describe("the domain the window works in", () => {
  test("it is the one it was in while that is there, else the first joined, else none", () => {
    expect(currentDomain(sample, "lab")).toBe("lab");
    expect(currentDomain(sample, null)).toBe("studio");
    expect(currentDomain(sample, "gone")).toBe("studio");
    expect(currentDomain({ ...sample, domains: [] }, "lab")).toBeNull();
  });

  test("a session's domain comes from its machine, archived ones too", () => {
    expect(domainOfSession(sample, "s01")).toBe("studio");
    const archived = sample.archived[0];
    expect(archived && domainOfSession(sample, archived.id)).toBeTruthy();
    expect(domainOfSession(sample, "nope")).toBeNull();
  });

  test("one domain's view of the snapshot keeps only its machines and what runs on them", () => {
    const lab = onlyDomain(sample, "lab");
    const machines = new Set(lab.machines.map((m) => m.id));
    expect(lab.machines.every((m) => m.domain === "lab")).toBe(true);
    expect(lab.sessions.length).toBeGreaterThan(0);
    expect([...lab.sessions, ...lab.archived].every((s) => machines.has(s.machine))).toBe(true);
    expect(lab.worktrees.every((w) => machines.has(w.machine))).toBe(true);
    expect(lab.domains).toEqual(sample.domains);
  });

  test("a domain whose hub cannot be reached or speaks another version cannot be used", () => {
    expect(isUsable(worst, "nas")).toBe(false);
    expect(isUsable(worst, "cloud")).toBe(false);
    expect(isUsable(worst, "pi")).toBe(false);
    expect(isUsable(worst, "edge")).toBe(true);
  });
});
