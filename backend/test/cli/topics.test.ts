import { expect, test } from "bun:test";
import { formatCliError, formatCliSuccess } from "../../src/cli/output.js";
import { parseCliArgs } from "../../src/cli/parse.js";

const options = { resolveCwd: (path = ".") => path, generateRequestId: () => "request" };
const parse = (...args: string[]) => parseCliArgs(["topic", ...args], options);
const terminal = { json: false, isTTY: true };

test("ls and get, a name in several words without quotes", () => {
  expect(parse("ls", "--limit", "5")).toMatchObject({ kind: "call", op: "topic/list", params: { limit: 5 } });
  expect(parse("get", "Inbox", "redesign")).toMatchObject({ kind: "call", op: "topic/get", params: { topic: "Inbox redesign" } });
  for (const args of [[], ["get"], ["create", "s1", "Mine"], ["rename", "t1", "Mine"], ["rm", "t1"]]) expect(parse(...args)).toMatchObject({ kind: "error" });
});

test("a topic on a terminal: its name, then each session under the one that sent it out", () => {
  const member = (id: string, title: string, more: object) => ({ id, title, main: false, status: "idle", agent: "codex", device: "Mac mini", ...more });
  const result = {
    topic: { id: "t1", name: "Inbox redesign", main_session: "s1" },
    sessions: [
      member("s1", "inbox-main", { main: true, status: "working", agent: "claude-code", repo: "cove", branch: "feat/inbox" }),
      member("s2", "inbox-api", { parent: "s1", status: "waiting" }),
      member("s3", "inbox-review", { parent: "s2", status: "closed" }),
      member("s4", "inbox-fork", {}),
    ],
  };
  const lines = formatCliSuccess("topic/get", result, terminal).trimEnd().split("\n");
  expect(lines[0]).toBe("Inbox redesign");
  const title = lines[1]!.indexOf("TITLE");
  expect(lines).toHaveLength(6);
  expect(lines[2]).toMatch(/^s1 +inbox-main +main +working +claude-code +Mac mini +cove +feat\/inbox$/);
  expect(lines[3]).toMatch(/^s2 {4,}inbox-api /);
  expect(lines[3]!.indexOf("inbox-api")).toBe(title + 2);
  expect(lines[4]!.indexOf("inbox-review")).toBe(title + 4);
  expect(lines[5]!.indexOf("inbox-fork")).toBe(title);
});

test("what is sent to a replaced session names the one that took over", () => {
  const error = { name: "session_replaced", retryable: false, session: "s9" };
  expect(formatCliError(error, terminal)).toContain("This session was replaced by s9. Send it there instead.");
  expect(JSON.parse(formatCliError(error, { json: true, isTTY: false }))).toMatchObject({ hint: "This session was replaced by s9. Send it there instead." });
});

test("topic defaults and repo edits keep remote paths on their device", () => {
  const current = (...args: string[]) => parseCliArgs(["topic", ...args], { ...options, sessionId: "s", resolveCwd: (path) => `/here/${path}` });
  expect(current("get")).toMatchObject({ op: "topic/get", params: {} });
  expect(current("repo", "add", "dir", "--note", "Tests")).toMatchObject({ kind: "topic_repo", add: true, ref: "/here/dir", note: "Tests" });
  expect(current("repo", "add", "D:\\test", "--on", "PC")).toMatchObject({ device: "PC", ref: "D:\\test" });
  expect(parse("repo", "rm", "Tools", "--topic", "Work")).toMatchObject({ kind: "topic_repo", add: false, ref: "Tools", topic: "Work" });
});
