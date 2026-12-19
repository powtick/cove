import { describe, expect, test } from "bun:test";
import type { Snapshot } from "../../design/fixtures/attention.js";
import { emptyLayout, navigation, navRows } from "../../design/fixtures/navigation.js";
import sampleJson from "../../design/fixtures/sample.json";
import { searchSnapshot } from "../src/renderer/src/search";

const sample = sampleJson as Snapshot;
const both = new Set(["studio", "lab"]);
const listed = (snap: Snapshot) =>
  navRows(navigation(snap, emptyLayout()), { expanded: {}, archiveOpen: true, searching: true }).flatMap((r) => (r.kind === "group" || r.kind === "session" || r.kind === "archived" ? [r.key] : []));

describe("live search snapshot", () => {
  test("a query no hub matched lists nothing: no primary checkout brings its repository along", () => {
    const found = searchSnapshot(sample, "nothing-like-this", { searched: both, ids: new Set() });
    expect([found.sessions, found.archived, found.projects, found.worktrees]).toEqual([[], [], [], []]);
    expect(listed(found)).toEqual([]);
  });

  test("a hit lists its repository and branch, the repository named by its primary checkout", () => {
    const found = searchSnapshot(sample, "csv", { searched: both, ids: new Set(["s04"]) });
    expect(listed(found)).toEqual(["g:mini/harbor", "s:s04"]);
    expect(found.worktrees.map((w) => `${w.machine}/${w.branch}`).sort()).toEqual(["mini/feat/export-csv", "mini/main"]);
  });

  test("a terminal the hub found is no conversation and brings no repository", () => {
    const found = searchSnapshot(sample, "zsh", { searched: both, ids: new Set(["s02", "s13", "a03"]) });
    expect(listed(found)).toEqual([]);
  });

  test("a domain that did not answer searches its cache by title, repository, branch and device", () => {
    const found = searchSnapshot(sample, "bench", { searched: new Set(["studio"]), ids: new Set() });
    expect(found.sessions.map((s) => s.id)).toEqual([]);
    const cached = searchSnapshot(sample, "a11y", { searched: new Set(["studio"]), ids: new Set() });
    expect(listed(cached)).toEqual(["g:studio/tidepool", "s:s10"]);
  });

  test("a domain's name finds all its conversations, archived ones included", () => {
    const found = searchSnapshot(sample, "实验室", { searched: both, ids: new Set() });
    const keys = listed(found);
    expect(keys.filter((k) => k.startsWith("g:"))).toEqual(["g:studio/tidepool", "g:build-01/fieldnotes", "g:win-pc/beacon"]);
    expect(keys).toContain("s:s10");
    expect(keys).not.toContain("s:s09");
    expect(found.archived.every((s) => ["studio", "build-01", "build-02", "win-pc"].includes(s.machine))).toBe(true);
  });
});
