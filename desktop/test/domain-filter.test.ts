import { describe, expect, test } from "bun:test";
import { buildTree, type Snapshot } from "../../design/fixtures/attention.js";
import { onlyDomain, scopeOf, shownDomains } from "../../design/fixtures/domains.js";
import { type NavRow, navRows, sortableOf } from "../../design/fixtures/nav-rows.js";
import { emptyLayout, moveItem, navigation, navigationOf, orderKey } from "../../design/fixtures/navigation.js";
import sampleJson from "../../design/fixtures/sample.json";
import { hitsElsewhere, searchSnapshot } from "../src/renderer/src/search";
import { readScope, SCOPE_KEY, saveScope } from "../src/renderer/src/settings/preferences";

const sample = sampleJson as Snapshot;
const domains = [
  { id: "studio", name: "Studio" },
  { id: "lab", name: "Lab" },
];
const state = { expanded: {}, archiveOpen: false, searching: false };
const rows = (snap: Snapshot) => navRows(navigation(snap, emptyLayout()), state);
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

  test("only the domain's own devices; the others come back as they were", () => {
    const all = rows(sample);
    const shown = rows(lab);
    const mine = new Set(sample.machines.filter((m) => m.domain === "lab").map((m) => `n:${m.id}`));
    expect(keys(shown).filter((k) => k.startsWith("n:"))).toEqual(keys(all).filter((k) => mine.has(k)));
    expect(shown.length).toBeGreaterThan(mine.size);
    expect(keys(all)).toEqual(expect.arrayContaining(keys(shown).filter((k) => k !== "archive" && k !== "topics")));
    expect(keys(rows(sample))).toEqual(keys(all));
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
    const list = navRows(nav, state);
    const row = list.find((r) => r.kind === "group" && r.underPins && r.repo.key === b);
    const place = row && sortableOf(nav, layout, row, list);
    if (!place) throw new Error("a pinned repository can move");
    const moved = moveItem(layout, place.key, place.all, place.visible, 1, 0);
    expect(moved?.pins).toHaveLength(3);
    expect(moved?.pins).toContain(hidden);
    expect(moved?.pins.filter((k) => k !== hidden)).toEqual([b, a]);
  });

  test("reordering the shown devices leaves a hidden domain's where they were", () => {
    const own = (domain: string) => sample.machines.filter((m) => m.domain === domain).map((m) => m.id);
    const [first, second, ...rest] = own("lab");
    if (!first || !second) throw new Error("the sample needs two devices in the lab");
    const nav = navigation(lab, emptyLayout(), { whole: sample });
    const list = navRows(nav, state);
    const row = list.find((r) => r.kind === "device" && r.node.key === second);
    const place = row && sortableOf(nav, emptyLayout(), row, list);
    if (!place) throw new Error("a device can move");
    const moved = moveItem(emptyLayout(), place.key, place.all, place.visible, 1, 0);
    expect(moved?.orders[orderKey.devices()]).toEqual([...own("studio"), second, first, ...rest]);
    expect(navigation(sample, moved ?? emptyLayout()).order).toEqual([...own("studio"), second, first, ...rest]);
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
    expect(navigationOf(shown, buildTree(shown), emptyLayout(), { searching: true }).devices.every((d) => d.domain.id === "studio")).toBe(true);
  });

  test("says nothing when only the shown domain matches", () => {
    expect(hitsElsewhere(searchSnapshot(sample, "no such session anywhere", none), "studio")).toEqual([]);
  });
});
