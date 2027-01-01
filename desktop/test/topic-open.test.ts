// Where a session named in a conversation, resumed or forked opens (topics §7, modules §2, §6).
import { expect, test } from "bun:test";
import { placeFrom } from "../src/renderer/src/panes";
import type { Session } from "../src/renderer/src/shared";
import type { Module, TopicPage } from "../src/renderer/src/state";

const session = (id: string, topic?: string): Session => ({
  id,
  machine: "mac",
  repo: "harbor",
  branch: "main",
  agent: "claude",
  title: id,
  phase: "stopped",
  since: "",
  opened_at: "",
  ...(topic ? { topic } : {}),
});
const topic = (id: string, main: string) => ({ id, domain: "home", name: id, main, created_at: "2026-12-04T00:00:00Z", open: 1, closed: 0, version: 1 });

const from = (id: string, module: Module, page: TopicPage = { kind: "topic", id: "t" }, beside?: string) =>
  placeFrom(
    {
      module,
      topicPage: page,
      topicViews: { [module === "topics" ? "t" : module]: { face: "chat", beside: beside ? { id: beside, face: "chat" } : null } },
      snap: {
        now: "",
        time_zone: "UTC",
        domains: [],
        machines: [],
        worktrees: [],
        sessions: [session("main", "t"), session("sent", "t"), session("other", "u"), session("alone")],
        archived: [session("over", "t")],
        topics: [topic("t", "main"), topic("u", "other")],
      },
    },
    id,
  );

test("on the sessions page a session opens there, in a topic or not", () => {
  expect(from("sent", "sessions")).toBe("alone");
  expect(from("alone", "sessions")).toBe("alone");
});

test("on the automations page every session opens in the drawer", () => {
  expect(from("alone", "tasks")).toBe("next");
  expect(from("sent", "tasks", undefined, "alone")).toBe("next");
  expect(from("alone", "tasks", undefined, "alone")).toBe("beside");
});

test("on the plugins page every session opens in the drawer", () => {
  expect(from("alone", "plugins")).toBe("next");
  expect(from("sent", "plugins", undefined, "alone")).toBe("next");
  expect(from("alone", "plugins", undefined, "alone")).toBe("beside");
});

test("on a topic, one of its sessions opens next to the main one, closed ones too; one on screen stays where it is", () => {
  expect(from("sent", "topics")).toBe("next");
  expect(from("over", "topics")).toBe("next");
  expect(from("main", "topics", undefined, "sent")).toBe("main");
  expect(from("sent", "topics", undefined, "sent")).toBe("beside");
});

test("a session of another topic opens that topic, one of none the sessions page", () => {
  expect(from("other", "topics")).toBe("called");
  expect(from("alone", "topics")).toBe("called");
  expect(from("sent", "topics", { kind: "replace", id: "t", seq: 1 })).toBe("called");
});

test("from the inbox a session opens in its drawer, whatever topic it is in", () => {
  expect(from("sent", "inbox")).toBe("next");
  expect(from("alone", "inbox", undefined, "sent")).toBe("next");
  expect(from("sent", "inbox", undefined, "sent")).toBe("beside");
});

test("beside the graph every session of a topic opens there", () => {
  expect(from("other", "topics", { kind: "graph" })).toBe("next");
  expect(from("alone", "topics", { kind: "graph" })).toBe("called");
});
