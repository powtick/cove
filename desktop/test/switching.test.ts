import { describe, expect, test } from "bun:test";
import { type Snapshot, withConnection } from "../../design/fixtures/attention.js";
import { currentDomain, domainAt, domainDot, domainOfSession, isUsable, onlyDomain, othersDot, sessionsDot } from "../../design/fixtures/domains.js";
import { AVATAR_COLORS, avatarColor, initialOf, renamed } from "../../design/fixtures/profile.js";
import sampleJson from "../../design/fixtures/sample.json";
import worstJson from "../../design/fixtures/worst.json";

const sample = sampleJson as Snapshot;
const worst = worstJson as Snapshot;

describe("one domain at a time", () => {
  test("the current domain is the one chosen while it is there, else the first joined, else none", () => {
    expect(currentDomain(sample, "lab")).toBe("lab");
    expect(currentDomain(sample, null)).toBe("studio");
    expect(currentDomain(sample, "gone")).toBe("studio");
    expect(currentDomain({ ...sample, domains: [] }, "lab")).toBeNull();
  });

  test("⌃⌘N is the n-th domain in the order joined; past the end there is none", () => {
    expect(domainAt(worst, 1)).toBe("studio");
    expect(domainAt(worst, 9)).toBe("edge");
    expect(domainAt(worst, 10)).toBeNull();
    expect(domainAt(sample, 3)).toBeNull();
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

  test("each domain's dot: amber before red; red also from tasks or devices; hollow while it cannot be used", () => {
    expect(sessionsDot(sample, "studio")).toBe("needs_you");
    expect(domainDot(sample, "studio")).toBe("needs_you");
    expect(domainDot(worst, "nas")).toBe("offline");
    expect(domainDot(worst, "cloud")).toBe("offline");
    expect(domainDot(worst, "pi")).toBe("offline");
    expect(domainDot(worst, "gpu")).toBe("error");
    expect(domainDot(worst, "edge")).toBeNull();
    expect(domainDot(worst, "edge", true)).toBe("error");
    expect(isUsable(worst, "nas")).toBe(false);
    expect(isUsable(worst, "edge")).toBe(true);
  });

  test("a hub out of reach: its sessions' states are unknown, so they light nothing", () => {
    const down = withConnection(sample, "hub", "mini");
    expect(domainDot(down, "studio")).toBe("offline");
    expect(sessionsDot(down, "studio")).toBeNull();
  });

  test("the switcher's own dot is the other domains' most urgent, amber before red, never hollow", () => {
    expect(othersDot(sample, "lab")).toBe("needs_you");
    expect(othersDot(worst, "studio")).toBe("needs_you");
    const quiet: Snapshot = { ...worst, sessions: worst.sessions.filter((s) => s.machine !== "w-home" && s.machine !== "m3") };
    expect(othersDot(quiet, "studio")).toBe("error");
    // Only unusable domains left besides the current one: no dot on the switcher (the menu shows them hollow).
    const only: Snapshot = { ...worst, domains: worst.domains.filter((d) => ["studio", "nas", "cloud", "pi"].includes(d.id)) };
    expect(othersDot(only, "studio")).toBeNull();
    // A quiet lab with a failed task nobody has seen: red from outside its sessions.
    const labQuiet: Snapshot = { ...sample, sessions: sample.sessions.filter((s) => ["mini", "mbp"].includes(s.machine)) };
    expect(othersDot(labQuiet, "studio")).toBeNull();
    expect(othersDot(labQuiet, "studio", new Set(["lab"]))).toBe("error");
  });
});

describe("profile", () => {
  test("the first character: one CJK character, a Latin letter upper-cased, punctuation skipped", () => {
    expect(initialOf("工坊")).toBe("工");
    expect(initialOf("mira")).toBe("M");
    expect(initialOf("  (lab) ")).toBe("L");
    expect(initialOf("")).toBe("?");
  });

  test("the avatar's color follows the name, the same on every run, one of the eight", () => {
    const all = ["mira", "mchen", "陈米拉", "admin", "pi", "林间小屋的米拉"].map(avatarColor);
    expect(all.every((n) => n >= 1 && n <= AVATAR_COLORS)).toBe(true);
    expect(avatarColor("mira")).toBe(avatarColor(" mira "));
    expect(new Set(all).size).toBeGreaterThan(2);
  });

  test("renaming: trimmed; empty or unchanged is no change", () => {
    expect(renamed({ name: "mira" }, "  Mira Chen ")).toEqual({ name: "Mira Chen" });
    expect(renamed({ name: "mira" }, "   ")).toBeNull();
    expect(renamed({ name: "mira", photo: "x" }, "mira")).toBeNull();
  });
});
