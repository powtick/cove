// Topics on this side (design/topics.md): the rules both clients share (design/usecases/topics.json), and the hub's topics as
// the window keeps them.
import { expect, test } from "bun:test";
import type { Snapshot } from "@design/fixtures/attention.js";
import { moveItem, orderKey, parseLayout, topicList } from "@design/fixtures/navigation.js";
import { dispatchRow, dispatchTree, isOver, outsideTopics, type TopicNode, topicCandidates, topicState } from "@design/fixtures/topics.js";
import ordering from "../../design/usecases/topic-order.json";
import cases from "../../design/usecases/topics.json";

type Case = (typeof cases.cases)[number];
interface Given {
  id: string;
  topic?: string;
  by?: string;
  opened_at: string;
  closed_at?: string;
  attention?: string;
}

const SINCE = "2026-12-07T04:00:00.000Z";
const PHASE = { needs_you: "asking", error: "failed", working: "running", done: "stopped", idle: "stopped" } as const;

function snapshotOf(sessions: readonly Given[], topic: { main: string }): Snapshot {
  const made = sessions.map(({ attention = "idle", ...s }) => ({
    ...s,
    machine: "mac",
    repo: "harbor",
    branch: "main",
    agent: "claude" as const,
    title: s.id,
    phase: PHASE[attention as keyof typeof PHASE],
    since: SINCE,
    ...(attention === "done" ? {} : { seen_at: SINCE }),
  }));
  const open = made.filter((s) => s.closed_at === undefined);
  const topics = ["t", "u"].map((id) => ({
    id,
    domain: "home",
    name: id,
    main: topic.main,
    created_at: "2026-12-04T00:00:00Z",
    open: open.filter((s) => s.topic === id).length,
    closed: 0,
    version: 1,
  }));
  return {
    now: SINCE,
    time_zone: "UTC",
    domains: [{ id: "home", name: "Home" }],
    machines: [{ id: "mac", domain: "home", name: "Mac mini" }],
    worktrees: [],
    sessions: open,
    archived: made.filter((s) => s.closed_at !== undefined),
    topics,
  };
}

const rows = (nodes: readonly TopicNode[], depth = 0): [string, number, boolean][] => nodes.flatMap((n) => [[n.node.session.id, depth, n.open], ...rows(n.kids, depth + 1)]);
const topicIn = (snap: Snapshot) => snap.topics?.[0] ?? expect.unreachable("the topic");

test.each(cases.cases.map((c): [string, Case] => [c.id, c]))("the dispatch tree and the row: %s", (_, { input, expected }) => {
  const snap = snapshotOf(input.sessions, input);
  const { tree, closed } = dispatchTree(snap, topicIn(snap));
  expect(rows(tree)).toEqual(expected.tree as [string, number, boolean][]);
  if ("display" in expected && "current" in input) {
    const displayed = (nodes: TopicNode[]): [string, ReturnType<typeof dispatchRow>][] => nodes.flatMap((n) => [[n.node.session.id, dispatchRow(n, input.current)], ...displayed(n.kids)]);
    expect(Object.fromEntries(displayed(tree))).toEqual(expected.display);
  }
  expect(closed.map((s) => s.id)).toEqual(expected.closed);
  const { lead, waiting } = topicState(snap, topicIn(snap));
  expect<unknown[]>([lead?.attention ?? null, waiting]).toEqual([expected.lead, expected.waiting]);
  expect(isOver(topicIn(snap))).toBe(expected.lead === null);
});

test("out of reach nothing of a topic is known: a hollow ring, nobody waits", () => {
  const snap = snapshotOf([{ id: "m", topic: "t", opened_at: SINCE, attention: "needs_you" }], { main: "m" });
  const away = { ...snap, machines: snap.machines.map((m) => ({ ...m, status: "offline" as const })) };
  expect(topicState(away, topicIn(away))).toMatchObject({ lead: { offline: true }, waiting: 0 });
});

test("the session list is about the sessions of no topic; one whose topic is gone is one of them", () => {
  const at = "2026-12-07T01:00:00.000Z";
  const snap = snapshotOf(
    [
      { id: "in", topic: "t", opened_at: at },
      { id: "out", opened_at: at },
      { id: "left", topic: "gone", opened_at: at },
    ],
    { main: "in" },
  );
  expect(outsideTopics(snap).sessions.map((s) => s.id)).toEqual(["out", "left"]);
});

test("sessions that sent others out can become a topic; what is in one, or sent nothing out, is not offered", () => {
  const at = "2026-12-07T01:00:00.000Z";
  const snap = snapshotOf(
    [
      { id: "lead", opened_at: at },
      { id: "one", by: "lead", opened_at: at },
      { id: "two", by: "lead", opened_at: at, closed_at: at },
      { id: "m", topic: "t", opened_at: at },
      { id: "api", topic: "t", by: "m", opened_at: at },
    ],
    { main: "m" },
  );
  expect(topicCandidates(snap, 5).map(({ session, sent }) => [session.id, sent])).toEqual([["lead", 2]]);
});

for (const { id, input, expected } of ordering.cases) {
  test("topic order: " + id, () => {
    const topics = input.topics.map((item) => ({
      ...item,
      id: item.domain + "::" + item.id,
      name: item.id,
      main: item.id,
      open: "ended" in item && item.ended ? 0 : 1,
      closed: 0,
      version: 1,
    }));
    const layout = { pins: ["repo"], orders: { topics: input.saved, devices: ["mac"] } };
    const scope = input.domain ?? null;
    const list = topicList(topics, layout, scope);
    expect(list.visible).toEqual(expected.live);
    const moved = moveItem(layout, orderKey.topics(), list.all, list.visible, input.from, input.to);
    expect(moved).toEqual({ pins: ["repo"], orders: { topics: expected.saved, devices: ["mac"] } });
    const reopened = topicList(topics, parseLayout(moved), scope);
    expect(reopened.visible).toEqual(expected.saved.filter((id) => expected.live.includes(id)));
    expect(reopened.over).toEqual(list.over);
  });
}
