import { describe, expect, test } from "bun:test";
import type { Snapshot } from "../../design/fixtures/attention.js";
import sampleJson from "../../design/fixtures/sample.json";
import settingsJson from "../../design/fixtures/settings.json";
import { entryBranch, fromRepo, installedOn, lastLooked, settled, startFrom } from "../src/renderer/src/new-from";

const sample = sampleJson as Snapshot;

describe("where a new session from a place starts", () => {
  test("a branch row its own branch, a session its session's place and agent, a project row its main checkout", () => {
    expect(startFrom(sample, { kind: "branch", key: "mini/harbor/feat/export-csv" }, null)).toEqual({ target: { machine: "mini", repo: "harbor", branch: "feat/export-csv" } });
    expect(startFrom(sample, { kind: "session", id: "s01" }, null)).toEqual({ target: { machine: "mini", repo: "harbor", branch: "fix/retry-backoff" }, agent: "claude" });
    expect(startFrom(sample, { kind: "project", machine: "mbp", repo: "harbor" }, null)).toEqual({ target: { machine: "mbp", repo: "harbor", branch: "main" } });
    expect(startFrom(sample, { kind: "project", machine: "mbp", repo: "notes" }, null)).toEqual({ target: { machine: "mbp", repo: "notes", branch: "" } });
  });

  test("with no place, the session last looked at", () => {
    expect(startFrom(sample, null, "s06").target).toEqual({ machine: "mbp", repo: "lantern", branch: "main" });
    expect(lastLooked("s:s06")).toBe("s06");
    expect(lastLooked("b:mbp/lantern/main")).toBeNull();
  });

  test("a project row before its project is listed stays on that project, not on another session's place", () => {
    const sessionsOnly: Snapshot = { ...sample, projects: [] };
    expect(startFrom(sessionsOnly, { kind: "project", machine: "mbp", repo: "harbor" }, null)).toEqual({ target: { machine: "mbp", repo: "harbor", branch: "" } });
  });

  test("the action log's branch", () => {
    expect(entryBranch(sample, { kind: "session", id: "s01" })).toBe("mini/harbor/fix/retry-backoff");
    expect(entryBranch(sample, { kind: "project", machine: "mini", repo: "harbor" })).toBe("mini/harbor/main");
    expect(entryBranch(sample, null)).toBeNull();
  });
});

describe("whether the start can stay while a hub's data arrives", () => {
  // The devices first, then the projects and the sessions: a start taken too early is taken again.
  const devicesOnly: Snapshot = { ...sample, projects: [], worktrees: [], sessions: [], archived: [] };
  const projectRow = { kind: "project" as const, machine: "mbp", repo: "harbor" };

  test("nowhere stays only on a device with no projects; once its projects are there it is taken again", () => {
    const early = startFrom(devicesOnly, null, null).target;
    expect(early).toEqual({ machine: "mini", repo: "", branch: "" });
    expect(settled(devicesOnly, null, null, early)).toBe(true);
    expect(settled(sample, null, null, early)).toBe(false);
    expect(settled(sample, null, null, startFrom(sample, null, null).target)).toBe(true);
  });

  test("the session last looked at, the session or the branch it was opened from: not there yet, not settled", () => {
    expect(settled(devicesOnly, null, "s06", startFrom(devicesOnly, null, "s06").target)).toBe(false);
    expect(settled(sample, null, "s06", startFrom(sample, null, "s06").target)).toBe(true);
    expect(settled(devicesOnly, { kind: "session", id: "s01" }, null, startFrom(devicesOnly, { kind: "session", id: "s01" }, null).target)).toBe(false);
    const branch = { kind: "branch" as const, key: "mini/harbor/feat/export-csv" };
    expect(settled(devicesOnly, branch, null, startFrom(devicesOnly, branch, null).target)).toBe(false);
    expect(settled(sample, branch, null, startFrom(sample, branch, null).target)).toBe(true);
  });

  test("a project row's project not there yet, nor a place gone: not settled; its main checkout once it is", () => {
    expect(settled(devicesOnly, projectRow, null, startFrom(devicesOnly, projectRow, null).target)).toBe(false);
    expect(settled(sample, projectRow, null, startFrom(sample, projectRow, null).target)).toBe(true);
    expect(settled(sample, null, null, { machine: "mini", repo: "harbor", branch: "gone" })).toBe(false);
    expect(settled(sample, null, null, { machine: "mini", repo: "gone", branch: "main" })).toBe(false);
  });
});

describe("the agents a device has installed", () => {
  test("the sample lists only those installed; a device it says nothing of, nothing known", () => {
    expect(installedOn(settingsJson.demo.machines, "build-02")).toEqual(["claude"]);
    expect(installedOn(settingsJson.demo.machines, "nowhere")).toBeNull();
  });
});

describe("New Session while the list is about one repository", () => {
  test("starts in that repository on its device", () => {
    expect(fromRepo(sample, "mini/harbor")).toMatchObject({ kind: "project", machine: "mini", repo: "harbor" });
    expect(startFrom(sample, fromRepo(sample, "mbp/notes"), "s06").target).toEqual({ machine: "mbp", repo: "notes", branch: "" });
  });

  test("with none picked, or one that is gone, it starts as it always does", () => {
    expect(fromRepo(sample, null)).toBeNull();
    expect(fromRepo(sample, "mini/removed")).toBeNull();
  });
});
