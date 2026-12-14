import { expect, test } from "bun:test";
import { CLI_SUBCOMMANDS, formatCliSuccess, parseCliArgs, renderHelpText } from "../../src/cli/index.js";
import { cliExitCodeOf } from "../../src/cli/output.js";

function parse(...args: string[]) {
  return parseCliArgs(args, { resolveCwd: () => "/project", generateRequestId: () => "request" });
}

test("background commands address an exact ID and forward idempotency and paging", () => {
  expect(parse("agent", "send", "peer", "child", "hello", "again")).toMatchObject({
    op: "session/agent_message",
    params: { session: "peer", agent: "child", text: "hello again", idempotency_key: "request" },
  });
  expect(parse("agent", "send", "s", "a", "-- note")).toMatchObject({ kind: "call", params: { text: "-- note" } });
  expect(parse("bg", "stop", "s", "t", "--request-id", "my-id")).toMatchObject({ op: "session/background_stop", params: { session: "s", task: "t", idempotency_key: "my-id" } });
  expect(parse("bg", "stop", "s", "--all")).toMatchObject({ op: "session/background_stop", params: { session: "s", all: true, idempotency_key: "request" } });
  expect(parse("bg", "output", "s", "t", "--limit", "2", "--after", "page")).toMatchObject({ op: "session/task_output", params: { session: "s", task: "t", limit: 2, after: "page" } });
  expect(parse("bg", "events", "s", "m")).toMatchObject({ op: "session/monitor_events", params: { session: "s", task: "m" } });
  for (const command of ["agent send", "bg stop", "bg output", "bg events"]) expect(renderHelpText()).toContain("cove " + command);
  for (const command of ["agent send", "bg stop"]) expect(CLI_SUBCOMMANDS.find((c) => c.usage.startsWith("cove " + command + " "))?.errors).toContain("archived");
  const result = { items: ["\x1b[32mb", "a"], next: "more" };
  expect(JSON.parse(formatCliSuccess("session/task_output", result, { json: false, isTTY: true }))).toEqual(result);
  for (const name of ["unknown_subagent", "invalid_target", "not_idle", "unknown_task", "task_not_stoppable", "capability_missing"]) expect(cliExitCodeOf({ name, retryable: false })).toBe(3);
});

test("the CLI rejects missing and conflicting targets before dispatch", () => {
  for (const line of ["agent send s child", "bg stop s", "bg stop s t --all", "bg events s t --limit 201", "bg output s t t"]) {
    expect(parse(...line.split(" ")).kind).toBe("error");
  }
  expect(parse("call", "session/background_stop", JSON.stringify({ session: "s", all: true, task: "t" })).kind).toBe("error");
});
