// The inbox on this side (design/inbox.md): the rules both clients share (design/usecases/inbox.json), the hubs' entries
// as the page keeps them, and the marks it sends.
import { expect, test } from "bun:test";
import type { Snapshot } from "@design/fixtures/attention.js";
import { inboxMark, inboxView, type Matter, type Moves, showQuestion } from "@design/fixtures/inbox.js";
import cases from "../../design/usecases/inbox.json";
import { memoryBackend } from "../src/renderer/src/data/cache";
import { type HubDataRuntime, startHubData } from "../src/renderer/src/data/hub";
import { entriesOf, Marks, moveEntryOp } from "../src/renderer/src/data/inbox";
import { scoped } from "../src/renderer/src/data/view";
import { entryText } from "../src/renderer/src/inbox/text";
import strings from "../src/shared/strings.json";
import { domainInfo, HUB_ID, MockBridge, MockWire, StepClock } from "./data-wire";

type Case = (typeof cases.cases)[number];
type Given = Pick<Matter, "id" | "domain" | "kind" | "state" | "version" | "at"> & Partial<Matter>;

const matter = (given: Given): Matter => ({ request: given.id, waits: false, title: given.id, seen: false, ...given });

function snapshotOf({ sessions, topics }: Case["input"]): Snapshot {
  const place = { machine: "mac", repo: "harbor", branch: "main", agent: "claude", phase: "stopped", since: "", opened_at: "" } as const;
  return {
    now: "",
    time_zone: "UTC",
    domains: [],
    machines: [],
    worktrees: [],
    sessions: sessions.map((s) => ({ ...place, ...s, title: s.id })),
    archived: [],
    topics: topics.map((id) => ({ id, domain: "home", name: id, main: "main", created_at: "2026-12-04T00:00:00Z", open: 1, closed: 0, version: 1 })),
  };
}

test.each(cases.questions)("automatic async question: $id", ({ enabled, live, state, dismissed, show }) => {
  expect(showQuestion(enabled, live, state, dismissed)).toBe(show);
});

test.each(cases.cases.map((c): [string, Case] => [c.id, c]))("the page: %s", (_, { input, expected }) => {
  const entries = (input.entries as Given[]).map(matter);
  const moves: Moves = Object.fromEntries(
    Object.entries(input.moves as Record<string, { entry: Given; to: "done" | "open" | "later"; back?: true }>).map(([id, moved]) => [id, { ...moved, entry: matter(moved.entry) }]),
  );
  const view = inboxView(snapshotOf(input), entries, input.at as Parameters<typeof inboxView>[2], moves);
  const topics = view.groups.flatMap((group) => group.topics.map(({ topic, rows, count }) => [topic.id, rows.map((row) => row.entry.id), count]));
  expect<unknown>({ ...view, groups: view.groups.map(({ type, rows }) => [type, rows.map((row) => [row.entry.id, row.moved])]), topics, mark: inboxMark(entries, moves) }).toEqual(expected);
});

test("an entry says what is asked, for a permission what it is for, and what went wrong", () => {
  const base = matter({ id: "e", domain: "d", kind: "pending", state: "open", version: 1, at: "" });
  const text = (change: Partial<Matter>) => entryText(strings.en, { ...base, ...change });
  expect(text({ card: "permission", preview: "git push" })).toBe("Approval requested: git push");
  expect(text({ card: "permission" })).toBe("Approval requested");
  expect(text({ card: "question", preview: "Which one?" })).toBe("Which one?");
  expect(text({ card: "plan_approval", preview: "Paging" })).toBe("Plan approval requested: Paging");
  expect(text({ kind: "error" })).toBe("This turn failed");
  expect(text({ kind: "error", task: "t", reason: "host_unreachable" })).toBe("Device offline");
  expect(text({ kind: "done", task: "t" })).toBe("Succeeded");
  expect(text({ kind: "done" })).toBe("Completed");
});

async function joined(modules?: string[]) {
  const wire = new MockWire();
  if (modules) wire.hub.setScenario(undefined, { modules });
  const runtime = startHubData({ bridge: new MockBridge(wire, domainInfo()), clock: new StepClock(), version: "0.1.0", cache: () => memoryBackend() });
  await runtime.refresh();
  await wire.settle();
  return { wire, runtime, entries: () => entriesOf(runtime.store.getState()) };
}

const pending = (entries: readonly Matter[]) => entries.find((entry) => entry.kind === "pending") ?? expect.unreachable("something waits");

test("the hub's entries are the page's, and what another client does to one shows here", async () => {
  const { wire, runtime, entries } = await joined();
  const first = pending(entries());
  expect(first).toMatchObject({ domain: HUB_ID, state: "open", waits: true });
  expect(first.session?.startsWith(scoped(HUB_ID, ""))).toBe(true);
  // One the hub did not change is the same object as before.
  expect(entries()[0]).toBe(entries()[0]);
  const asked = moveEntryOp(runtime, first.id, { version: first.version }, "later");
  await wire.settle();
  const { version } = await asked;
  expect(entries().find((entry) => entry.id === first.id)).toMatchObject({ state: "later", version });
  // Its agent stands still until it is answered.
  expect(await refused(wire, runtime, first.id, version, "done")).toBe("forbidden");
  // As it was before that move, it is no longer what the person saw.
  expect(await refused(wire, runtime, first.id, first.version, "open")).toBe("conflict");
});

async function refused(wire: MockWire, runtime: HubDataRuntime, id: string, version: number, to: "done" | "open"): Promise<string> {
  const asked = moveEntryOp(runtime, id, { version }, to).then(
    () => "taken",
    (error: Error) => error.name,
  );
  await wire.settle();
  return asked;
}

test("a move is taken back from where it left the entry, also once the hub has answered", async () => {
  const { wire, runtime, entries } = await joined();
  const first = pending(entries());
  const marks = new Marks();
  const later = marks.send(runtime, first.id, first, "later");
  await wire.settle();
  expect(await later).toEqual({ id: first.id, version: first.version + 1 });
  // The row still has the entry as it was when it was moved.
  const back = marks.send(runtime, first.id, first, "open");
  await wire.settle();
  expect(await back).toEqual({ id: first.id, version: first.version + 2 });
});

test("a hub without the module is not asked for it", async () => {
  const { wire, entries } = await joined(["push", "topics"]);
  expect(entries()).toEqual([]);
  expect(JSON.stringify(wire.requests)).not.toContain('"inbox');
});

test("pending plugin events have their own group after tasks", () => {
  const fixture = cases.cases[0];
  if (!fixture) throw new Error("missing inbox fixture");
  const snap = snapshotOf(fixture.input);
  const base = matter({ id: "mail", domain: "home", kind: "pending", state: "open", version: 1, at: "", title: "Invoice", event: { count: 3, type: "mail", test: false } });
  const { event: _, ...rest } = base;
  const rows = [base, { ...rest, id: "task", task: "nightly" }];
  const view = inboxView(snap, rows, { tab: "todo", type: null, scope: null });
  expect(view.groups.map((g) => g.type)).toEqual(["tasks", "plugins"]);
  expect(view.tabs.todo).toBe(2);
  expect(entryText(strings.en, base)).toBe("Invoice");
});
