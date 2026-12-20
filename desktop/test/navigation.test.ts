import { describe, expect, test } from "bun:test";
import { buildTree, closeSession, hasChat, markSeen, mostUrgent, restoreSession, type Snapshot, setPhase } from "../../design/fixtures/attention.js";
import {
  conversationsOf,
  emptyLayout,
  hardwareOf,
  type Layout,
  moveItem,
  type NavRow,
  navigation,
  navigationOf,
  navRows,
  orderKey,
  parseLayout,
  sortableOf,
  togglePin,
} from "../../design/fixtures/navigation.js";
import sampleJson from "../../design/fixtures/sample.json";
import zh from "../../design/strings/zh.json";
import { searchSnapshot } from "../src/renderer/src/search";

const sample = sampleJson as Snapshot;
function searchList(snap: Snapshot, query: string, layout = emptyLayout()) {
  const results = searchSnapshot(snap, query, { searched: new Set(), ids: new Set() }, zh.agent.shell);
  return navigationOf(results, buildTree(results), layout, true);
}
const rowsOf = (snap: Snapshot, layout: Layout = emptyLayout(), expanded: Record<string, boolean> = {}, query = "") => {
  const searching = query.trim() !== "";
  const nav = searching ? searchList(snap, query, layout) : navigation(snap, layout);
  return navRows(nav, { expanded, archiveOpen: false, searching });
};
const keys = (rows: NavRow[]) => rows.map((r) => r.key);
const outline = (rows: NavRow[]) =>
  rows
    .filter((r) => r.kind !== "archive" && r.kind !== "archived")
    .map((r) => {
      if (r.kind === "domain") return `# ${r.node.domain.name}`;
      if (r.kind === "device") return `- ${r.node.machine.name}`;
      if (r.kind === "group") return `  ${r.repo.group.repo}${r.repo.mainBranch ? ` · ${r.repo.mainBranch}` : ""}`;
      if (r.kind === "branch") return `    ⑂ ${r.branch.worktree.branch}`;
      if (r.kind === "session") return `      ${r.node.session.id}`;
      return "pinned";
    });

/** Two hubs whose own ids collide: the same device, project, branch and session ids on each, scoped as the App scopes them. */
function twoHubs(): Snapshot {
  const hub = (id: string, name: string, title: string) => ({
    domain: { id, name },
    machine: { id: `${id}/dev-1`, domain: id, name: "Mac mini", platform: "macos" },
    worktree: { id: "wt-1", machine: `${id}/dev-1`, repo: "harbor", project: "ws-1", branch: "main", path: "~/code/harbor", main: true },
    project: { machine: `${id}/dev-1`, name: "harbor", path: "~/code/harbor", id: "ws-1", git: { worktrees_dir: "", branches: ["main"], remote: [] } },
    session: {
      id: `${id}/s-1`,
      machine: `${id}/dev-1`,
      repo: "harbor",
      project: "ws-1",
      branch: "main",
      agent: "claude" as const,
      title,
      phase: "stopped" as const,
      since: "2026-12-05T10:00:00Z",
      opened_at: "2026-12-05T09:00:00Z",
      seen_at: "2026-12-05T10:01:00Z",
    },
  });
  const a = hub("hub-a", "Home", "home task");
  const b = hub("hub-b", "Work", "work task");
  return {
    now: "2026-12-05T10:30:00Z",
    time_zone: "UTC",
    domains: [a.domain, b.domain],
    machines: [a.machine, b.machine],
    worktrees: [a.worktree, b.worktree],
    projects: [a.project, b.project],
    sessions: [a.session, b.session],
    archived: [],
  };
}

describe("navigation", () => {
  test("domain → device → repository (with its primary checkout's branch) → worktrees → sessions, every domain in one list", () => {
    expect(outline(rowsOf(sample))).toEqual([
      "# 工坊",
      "- Mac mini",
      "  harbor · main",
      "      s02",
      "      s03",
      "      s15",
      "    ⑂ feat/export-csv",
      "      s04",
      "    ⑂ fix/retry-backoff",
      "      s01",
      "- MacBook Pro",
      "  lantern · main",
      "      s06",
      "    ⑂ feat/plugin-api",
      "      s07",
      "  harbor · main",
      "      s05",
      "  notes",
      "# 实验室",
      "- Mac Studio",
      "  tidepool · main",
      "      s11",
      "    ⑂ perf/virtual-list",
      "      s09",
      "      s08",
      "    ⑂ fix/a11y-labels",
      "      s10",
      "- build-01",
      "  fieldnotes · main",
      "      s12",
      "      s14",
      "    ⑂ docs/getting-started",
      "      s13",
      "- build-02",
      "- Windows PC",
      "  beacon · main",
      "      s16",
    ]);
  });

  test("terminals have rows, including a checkout with only a terminal and a closed terminal in search", () => {
    expect(keys(rowsOf(sample))).toContain("b:build-01/fieldnotes/docs/getting-started");
    expect(navigation(sample, emptyLayout()).archived.map((n) => n.session.id)).toContain("a03");
    expect(keys(rowsOf(sample, emptyLayout(), {}, "zsh")).filter((k) => /^(a|s):/.test(k))).toEqual(["s:s02", "s:s13", "a:a03"]);
  });

  test("only the active agent occupies a shared terminal, even when searching for the shell alone", () => {
    expect(keys(rowsOf(sample))).toContain("s:s03");
    expect(keys(rowsOf(sample))).not.toContain("s:s17");
    expect(keys(rowsOf(sample, emptyLayout(), {}, "dev shell"))).toEqual([]);
    const exited = closeSession(sample, "s03", "exit");
    expect(keys(rowsOf(exited))).toContain("s:s17");
    expect(keys(rowsOf(exited, emptyLayout(), {}, "dev shell"))).toContain("s:s17");
    expect(keys(rowsOf(restoreSession(exited, "s03")))).toContain("s:s17");
  });

  test("the shell's own row keeps its state but only conversations can lead, including on first open", () => {
    const asking = setPhase(setPhase(sample, "s13", "asking"), "s09", "asking");
    const shells = { ...asking, sessions: asking.sessions.filter((s) => !hasChat(s.agent)) };
    expect(mostUrgent(conversationsOf(shells))).toBeNull();
    expect(mostUrgent(conversationsOf(asking))?.id).toBe("s10");
    const row = rowsOf(asking).find((r) => r.key === "s:s13");
    expect(row).toMatchObject({ kind: "session", node: { attention: "needs_you" } });
    const only = "b:build-01/fieldnotes/docs/getting-started";
    const mixed = "b:studio/tidepool/perf/virtual-list";
    const folded = rowsOf(asking, emptyLayout(), { [only]: false, [mixed]: false });
    expect(folded.find((r) => r.key === only)).toMatchObject({ lead: null });
    expect(folded.find((r) => r.key === mixed)).toMatchObject({ lead: { session: { id: "s08" } } });
  });

  test("the same ids on two hubs stay two domains, two devices, two repositories and two sessions", () => {
    const rows = rowsOf(twoHubs());
    expect(keys(rows)).toEqual(["d:hub-a", "n:hub-a/dev-1", "g:hub-a/dev-1/ws-1", "s:hub-a/s-1", "d:hub-b", "n:hub-b/dev-1", "g:hub-b/dev-1/ws-1", "s:hub-b/s-1"]);
    // Pinning, folding and ordering one never touches the other.
    const pinned = togglePin(emptyLayout(), "hub-b/dev-1/ws-1");
    // Its only repository pinned, the Work domain has nothing left to show under it.
    expect(outline(rowsOf(twoHubs(), pinned, { "d:hub-a": false }))).toEqual(["pinned", "  harbor · main", "      hub-b/s-1", "# Home"]);
    const moved = moveItem(emptyLayout(), orderKey.domains(), ["hub-a", "hub-b"], ["hub-a", "hub-b"], 0, 1);
    expect(keys(rowsOf(twoHubs(), moved ?? emptyLayout())).filter((k) => k.startsWith("d:"))).toEqual(["d:hub-b", "d:hub-a"]);
  });

  test("a pinned repository moves under Pinned with its device label and whole subtree; unpinning puts it back in its slot", () => {
    const pinned = togglePin(emptyLayout(), "mbp/lantern");
    const rows = rowsOf(sample, pinned);
    expect(outline(rows).slice(0, 5)).toEqual(["pinned", "  lantern · main", "      s06", "    ⑂ feat/plugin-api", "      s07"]);
    const pinnedRow = rows[1];
    expect(pinnedRow?.kind === "group" && pinnedRow.underPins && pinnedRow.group.machine.name).toBe("MacBook Pro");
    expect(rows.filter((r) => r.key === "g:mbp/lantern")).toHaveLength(1);
    // Moving the other repositories on that device keeps the pinned one's slot.
    const nav = navigation(sample, pinned);
    const harbor = rows.find((r) => r.key === "g:mbp/harbor")!;
    const place = sortableOf(nav, pinned, harbor)!;
    expect(place).toEqual({ key: "repos/mbp", id: "mbp/harbor", all: ["mbp/lantern", "mbp/harbor", "mbp/notes"], visible: ["mbp/harbor", "mbp/notes"] });
    const moved = moveItem(pinned, place.key, place.all, place.visible, 0, 1)!;
    expect(moved.orders["repos/mbp"]).toEqual(["mbp/lantern", "mbp/notes", "mbp/harbor"]);
    const back = togglePin(moved, "mbp/lantern");
    const mbp = keys(rowsOf(sample, back)).filter((k) => k.startsWith("g:mbp/"));
    expect(mbp).toEqual(["g:mbp/lantern", "g:mbp/notes", "g:mbp/harbor"]);
  });

  test("a device whose every repository is pinned leaves the list; a domain with no device left does too", () => {
    const layout = togglePin(togglePin(emptyLayout(), "studio/tidepool"), "build-01/fieldnotes");
    const domainKeys = keys(rowsOf(sample, layout)).filter((k) => k.startsWith("d:") || k.startsWith("n:"));
    expect(domainKeys).toEqual(["d:studio", "n:mini", "n:mbp", "d:lab", "n:build-02", "n:win-pc"]);
    expect(layout.pins).toEqual(["build-01/fieldnotes", "studio/tidepool"]);
  });

  test("a device or domain hidden by its pins, or not seen now, keeps its slot while its siblings move", () => {
    const pinned = togglePin(emptyLayout(), "studio/tidepool");
    const nav = navigation(sample, pinned);
    const buildTwo = navRows(nav, { expanded: {}, archiveOpen: false, searching: false }).find((r) => r.key === "n:build-02")!;
    const place = sortableOf(nav, pinned, buildTwo)!;
    expect(place).toEqual({ key: "devices/lab", id: "build-02", all: ["studio", "build-01", "build-02", "win-pc"], visible: ["build-01", "build-02", "win-pc"] });
    const moved = moveItem(pinned, place.key, place.all, place.visible, 1, 0)!;
    expect(moved.orders["devices/lab"]).toEqual(["studio", "build-02", "build-01", "win-pc"]);
    expect(navigation(sample, togglePin(moved, "studio/tidepool")).domains[1]?.devices.map((d) => d.key)).toEqual(["studio", "build-02", "build-01", "win-pc"]);
    // A domain whose every repository is pinned is still counted among the domains.
    const studio = navigation(sample, emptyLayout()).domains[0]!.devices.flatMap((d) => d.order);
    const hidden = studio.reduce((layout, group) => togglePin(layout, group), emptyLayout());
    const without = navigation(sample, hidden);
    expect([without.domains.map((d) => d.key), without.order]).toEqual([["lab"], ["studio", "lab"]]);
    // A saved id the client doesn't see now (a hub still connecting) keeps its slot.
    const saved = { ...emptyLayout(), orders: { domains: ["gone", "studio", "lab"] } };
    expect(moveItem(saved, "domains", ["studio", "lab"], ["studio", "lab"], 1, 0)?.orders["domains"]).toEqual(["gone", "lab", "studio"]);
  });

  test("the primary checkout can move below a worktree and then has its own row; every level moves only among its siblings", () => {
    const nav = navigation(sample, emptyLayout());
    const rows = navRows(nav, { expanded: {}, archiveOpen: false, searching: false });
    const fix = rows.find((r) => r.key === "b:mini/harbor/fix/retry-backoff")!;
    const place = sortableOf(nav, emptyLayout(), fix)!;
    expect(place.visible).toEqual(["mini/harbor/main", "mini/harbor/feat/export-csv", "mini/harbor/fix/retry-backoff"]);
    const layout = moveItem(emptyLayout(), place.key, place.all, place.visible, 2, 0)!;
    const after = outline(rowsOf(sample, layout));
    expect(after.slice(2, 11)).toEqual(["  harbor · main", "    ⑂ fix/retry-backoff", "      s01", "    ⑂ main", "      s02", "      s03", "      s15", "    ⑂ feat/export-csv", "      s04"]);
    // Sessions move within their branch, devices within their domain.
    const s03 = rows.find((r) => r.key === "s:s03")!;
    expect(sortableOf(nav, emptyLayout(), s03)?.visible).toEqual(["s02", "s03", "s15"]);
    const mini = rows.find((r) => r.key === "n:mini")!;
    expect(sortableOf(nav, emptyLayout(), mini)?.visible).toEqual(["mini", "mbp"]);
    // A lone sibling and Pinned do not move.
    expect(sortableOf(nav, emptyLayout(), rows.find((r) => r.key === "s:s01")!)).toBeNull();
  });

  test("folded domains, devices, repositories and worktrees hide their children and show the most urgent session inside", () => {
    const rows = rowsOf(sample, emptyLayout(), { "d:lab": false, "n:mini": false, "g:mbp/lantern": false });
    const lead = (key: string, list: NavRow[] = rows) => {
      const row = list.find((r) => r.key === key);
      return row && "lead" in row ? (row.lead?.session.id ?? null) : undefined;
    };
    expect(lead("d:lab")).toBe("s10");
    expect(lead("n:mini")).toBe("s15");
    expect(lead("g:mbp/lantern")).toBe("s07");
    expect(keys(rows).filter((k) => k.startsWith("s:"))).toEqual(["s:s05"]);
    // Folded worktrees hide only their own sessions and show their most urgent session inside.
    const branchKey = "b:mini/harbor/feat/export-csv";
    const folded = rowsOf(sample, emptyLayout(), { [branchKey]: false, "b:studio/tidepool/perf/virtual-list": false });
    expect(keys(folded)).toContain(branchKey);
    expect(keys(folded)).not.toContain("s:s04");
    expect(keys(folded)).toContain("s:s01");
    expect(keys(folded)).not.toContain("s:s08");
    expect(lead(branchKey, folded)).toBe("s04");
    expect(lead("b:studio/tidepool/perf/virtual-list", folded)).toBe("s08");
    const branchRow = folded.find((r) => r.key === branchKey);
    expect(branchRow?.kind === "branch" && branchRow.expanded).toBe(false);
    // Searching unfolds folded worktrees; clearing restores the fold.
    const searched = rowsOf(sample, emptyLayout(), { [branchKey]: false }, "export-csv");
    expect(keys(searched)).toContain("s:s04");
    expect(searched.find((r) => r.key === branchKey)).toMatchObject({ kind: "branch", expanded: true, lead: null });
    // Nothing urgent inside: nothing at the end.
    const calm = markSeen(setPhase(setPhase(sample, "s07", "stopped"), "s06", "stopped"), "s07");
    const quiet = rowsOf(markSeen(calm, "s06"), emptyLayout(), { "g:mbp/lantern": false }).find((r) => r.key === "g:mbp/lantern");
    expect(quiet && "lead" in quiet ? quiet.lead : "missing").toBeNull();
    const quietBranch = rowsOf(markSeen(setPhase(sample, "s04", "stopped"), "s04"), emptyLayout(), { [branchKey]: false }).find((r) => r.key === branchKey);
    expect(quietBranch && "lead" in quietBranch ? quietBranch.lead : "missing").toBeNull();
    // A primary checkout moved below a worktree folds on its own, and shows its sessions again if moved back to lead.
    const moved = moveItem(
      emptyLayout(),
      "branches/mini/harbor",
      ["mini/harbor/main", "mini/harbor/feat/export-csv", "mini/harbor/fix/retry-backoff"],
      ["mini/harbor/main", "mini/harbor/feat/export-csv", "mini/harbor/fix/retry-backoff"],
      2,
      0,
    )!;
    const foldedMain = rowsOf(sample, moved, { "b:mini/harbor/main": false });
    expect(keys(foldedMain)).toContain("b:mini/harbor/main");
    expect(keys(foldedMain)).not.toContain("s:s03");
    expect(lead("b:mini/harbor/main", foldedMain)).toBe("s15");
    expect(keys(rowsOf(sample, emptyLayout(), { "b:mini/harbor/main": false }))).toContain("s:s03");
  });

  test("sample search keeps a matching branch and finds an unnamed terminal by its localized title", () => {
    const rows = rowsOf(sample, emptyLayout(), {}, "plugin");
    expect(keys(rows)).toEqual(["d:studio", "n:mbp", "g:mbp/lantern", "b:mbp/lantern/feat/plugin-api", "s:s07"]);
    expect(keys(rowsOf(sample, emptyLayout(), {}, "no such thing"))).toEqual([]);
    const sessions = sample.sessions.map((s) => (s.id === "s02" ? { ...s, title: "" } : s));
    expect(keys(rowsOf({ ...sample, sessions }, emptyLayout(), {}, zh.agent.shell))).toContain("s:s02");
  });

  test("searching filters every domain and expands everything; nothing can move while searching", () => {
    const rows = rowsOf(sample, emptyLayout(), { "d:studio": false }, "a11y");
    expect(outline(rows)).toEqual(["# 实验室", "- Mac Studio", "  tidepool · main", "    ⑂ fix/a11y-labels", "      s10"]);
    // A domain's name finds its repositories whole, including their terminals and archive.
    const domain = searchList(sample, "实验室");
    expect(domain.domains.map((d) => d.key)).toEqual(["lab"]);
    expect(navRows(domain, { expanded: {}, archiveOpen: true, searching: true }).filter((r) => r.kind === "session").length).toBe(8);
    expect(domain.archived.length).toBeGreaterThan(0);
    expect(searchList(sample, "工坊").archived.map((n) => n.session.id)).toContain("a03");
    // Also on a device with no repository listed now.
    const gone = { ...sample.archived[0]!, id: "a99", machine: "build-02", repo: "attic", branch: "main", title: "旧会话", agent: "claude" as const };
    expect(searchList({ ...sample, archived: [...sample.archived, gone] }, "实验室").archived.map((n) => n.session.id)).toContain("a99");
  });

  test("a stored layout is read back defensively", () => {
    expect(parseLayout(null)).toEqual(emptyLayout());
    expect(parseLayout({ pins: ["a", "a", 3], orders: { x: ["1", "2", "1"], y: "no", z: [1] } })).toEqual({ pins: [], orders: { x: ["1", "2"] } });
    expect(parseLayout({ pins: ["a", "b", "a"], orders: [] })).toEqual({ pins: ["a", "b"], orders: {} });
  });

  test("devices are drawn by their hardware", () => {
    expect(hardwareOf({ name: "MacBook Pro", platform: "macos" })).toBe("laptop");
    expect(hardwareOf({ name: "studio-box", platform: "macos", model: "Mac Studio" })).toBe("studio");
    expect(hardwareOf({ name: "Mac mini" })).toBe("mini");
    expect(hardwareOf({ name: "build-01", platform: "linux" })).toBe("server");
    expect(hardwareOf({ name: "office", platform: "macos" })).toBe("desktop");
  });
});
