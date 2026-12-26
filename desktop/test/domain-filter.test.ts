import { describe, expect, test } from "bun:test";
import { buildTree, type Snapshot } from "../../design/fixtures/attention.js";
import { onlyDomain, scopeOf, shownDomains } from "../../design/fixtures/domains.js";
import { emptyLayout, type Layout, moveItem, type NavRow, navigation, navigationOf, navRows, orderKey, sortableOf } from "../../design/fixtures/navigation.js";
import sampleJson from "../../design/fixtures/sample.json";
import { hitsElsewhere, searchSnapshot } from "../src/renderer/src/search";
import { readScope, SCOPE_KEY, saveScope } from "../src/renderer/src/settings/preferences";

const sample = sampleJson as Snapshot;
const domains = [
  { id: "studio", name: "Studio" },
  { id: "lab", name: "Lab" },
];
const state = { expanded: {}, archiveOpen: false, searching: false };
const rows = (snap: Snapshot, single: boolean, expanded: Record<string, boolean> = {}, layout: Layout = emptyLayout()) => navRows(navigation(snap, layout), { ...state, expanded, single });
const keys = (list: NavRow[]) => list.map((r) => r.key);

describe("which domains show", () => {
  test("a chosen domain counts while it is joined beside another one", () => {
    expect(scopeOf(domains, "lab")).toBe("lab");
    expect(shownDomains(domains, "lab").map((d) => d.id)).toEqual(["lab"]);
    expect(scopeOf(domains, null)).toBeNull();
    expect(shownDomains(domains, null)).toBe(domains);
  });

  test("a domain that is gone, or the only one, filters nothing", () => {
    expect(scopeOf(domains, "office")).toBeNull();
    expect(shownDomains(domains, "office")).toBe(domains);
    expect(scopeOf(domains.slice(1), "lab")).toBeNull();
    expect(scopeOf([], "lab")).toBeNull();
  });

  test("the choice is kept on this computer until it is taken back", () => {
    const kept = new Map<string, string>();
    const storage = {
      getItem: (k: string) => kept.get(k) ?? null,
      setItem: (k: string, v: string) => {
        kept.set(k, v);
      },
      removeItem: (k: string) => {
        kept.delete(k);
      },
    };
    expect(readScope(storage)).toBeNull();
    saveScope(storage, "lab");
    expect(readScope(storage)).toBe("lab");
    saveScope(storage, null);
    expect(kept.has(SCOPE_KEY)).toBe(false);
  });
});

describe("the list under the filter", () => {
  const lab = onlyDomain(sample, "lab");

  test("only the domain's own rows, without its caption; the others come back as they were", () => {
    const all = rows(sample, false);
    const shown = rows(lab, true);
    expect(shown.some((r) => r.kind === "domain")).toBe(false);
    const start = keys(all).indexOf("d:lab");
    const end = all.findIndex((r, i) => i > start && (r.kind === "domain" || r.kind === "archive"));
    expect(keys(shown).filter((k) => k !== "archive")).toEqual(keys(all.slice(start + 1, end < 0 ? undefined : end)));
    expect(keys(rows(sample, false))).toEqual(keys(all));
  });

  test("a folded domain still lists its rows when it is the only one shown", () => {
    const folded = { "d:lab": false };
    expect(keys(rows(lab, true, folded))).toEqual(keys(rows(lab, true)));
    expect(rows(lab, true).length).toBeGreaterThan(1);
    expect(rows(sample, false, folded).find((r) => r.key === "d:lab")).toMatchObject({ expanded: false });
  });

  test("reordering the shown pins leaves the hidden domain's pin where it was", () => {
    const groups = buildTree(sample).groups;
    const of = (domain: string) => groups.filter((g) => sample.machines.find((m) => m.id === g.machine.id)?.domain === domain).map((g) => g.key);
    const [a, b] = of("studio");
    const [hidden] = of("lab");
    if (!a || !b || !hidden) throw new Error("the sample needs two studio repositories and one in the lab");
    const layout = { ...emptyLayout(), pins: [a, hidden, b] };
    const nav = navigation(onlyDomain(sample, "studio"), layout);
    expect(nav.pinned.map((r) => r.key)).toEqual([a, b]);
    const row = navRows(nav, { ...state, single: true }).find((r) => r.kind === "group" && r.underPins && r.repo.key === b);
    const place = row && sortableOf(nav, layout, row);
    if (!place) throw new Error("a pinned repository can move");
    const moved = moveItem(layout, place.key, place.all, place.visible, 1, 0);
    expect(moved?.pins).toHaveLength(3);
    expect(moved?.pins).toContain(hidden);
    expect(moved?.pins.filter((k) => k !== hidden)).toEqual([b, a]);
  });

  test("the hidden domain keeps its place in the order", () => {
    const layout = { ...emptyLayout(), orders: { [orderKey.domains()]: ["lab", "studio"] } };
    expect(navigation(lab, layout).order).toEqual(["lab", "studio"]);
  });

  test("an archived session of a removed device stays with its domain", () => {
    const [old] = sample.archived;
    if (!old) throw new Error("the sample has archived sessions");
    const snap = { ...sample, archived: [{ ...old, id: "gone", machine: "lab/old-box" }] };
    const domainOf = (machine: string) => machine.split("/")[0];
    expect(onlyDomain(snap, "lab", domainOf).archived.map((s) => s.id)).toEqual(["gone"]);
    expect(onlyDomain(snap, "studio", domainOf).archived).toEqual([]);
    expect(onlyDomain(snap, "lab").archived).toEqual([]);
  });
});

describe("search under the filter", () => {
  const none = { searched: new Set<string>(), ids: new Set<string>() };

  test("counts what the hidden domains have, by domain", () => {
    const title = sample.sessions.find((s) => sample.machines.find((m) => m.id === s.machine)?.domain === "lab")?.title ?? "";
    const found = searchSnapshot(sample, title, none);
    const lab = onlyDomain(found, "lab");
    expect(hitsElsewhere(found, "studio")).toEqual([{ id: "lab", name: sample.domains[1]?.name ?? "", count: lab.sessions.length + lab.archived.length }]);
    expect(lab.sessions.length).toBeGreaterThan(0);
    expect(hitsElsewhere(found, "lab").some((d) => d.id === "lab")).toBe(false);
    const shown = onlyDomain(found, "studio");
    expect(navigationOf(shown, buildTree(shown), emptyLayout(), true).domains.every((d) => d.key === "studio")).toBe(true);
  });

  test("says nothing when only the shown domain matches", () => {
    expect(hitsElsewhere(searchSnapshot(sample, "no such session anywhere", none), "studio")).toEqual([]);
  });
});
