import { expect, test } from "bun:test";
import { formatCliSuccess } from "../../src/cli/output.js";
import { parseCliArgs } from "../../src/cli/parse.js";
import { renderCommandHelp, renderHelpText, renderSkillDoc } from "../../src/ops/cli-reference.js";

const cli = (...args: string[]) => parseCliArgs(["--json", ...args], { generateRequestId: () => "rid", resolveCwd: () => "/repo" });
const event = {
  kind: "event",
  plugin: "mail",
  types: ["received", "changed"],
  sources: [
    { id: "Inbox", name: "Inbox" },
    { id: "f2", name: "f2" },
  ],
};
const flags = ["--event", "mail:received,changed", "--source", "Inbox", "--source", "f2", "--topic", "Invoices"];

test("create and explicitly edit event or time rules for a topic", () => {
  expect(cli("task", "edit", "t", "--version", "1", "--source", "Inbox")).toMatchObject({ params: { sources: ["Inbox"] } });
  const action = { kind: "send", topic: "Invoices", prompt: "Review" };
  expect(cli("task", "create", "Review", "--name", "Mail", ...flags)).toMatchObject({ op: "task/create", params: { request_id: "rid", triggers: [event], action } });
  expect(cli("task", "edit", "t", "--version", "1", "Review", ...flags)).toMatchObject({
    op: "task/update",
    params: { request_id: "rid", explicit_change: true, changes: { triggers: [event], action } },
  });
  expect(cli("task", "edit", "t", "--version", "1", "--topic", "X")).toMatchObject({ params: { topic: "X", explicit_change: true } });
  expect(cli("task", "create", "--name", "Mail", "--event", "mail:received", "--agent", "codex")).toMatchObject({ params: { action: { prompt: "", agent: "codex" } } });
  expect(cli("task", "create", "Review", "--name", "Mail", "--topic", "T", "--daily", "08:00")).toMatchObject({ params: { action: { topic: "T" } } });
  for (const extra of [["--terminal"], ["--agent", "shell"], ["--daily", "08:00"], ["--tz", "UTC"], ["--event", "x:y"]]) {
    for (const sub of [
      ["create", "--name", "N"],
      ["edit", "t", "--version", "1"],
    ]) {
      expect(cli("task", ...sub, "Review", "--event", "mail:received", ...extra).kind).toBe("error");
    }
  }
  expect(cli("task", "edit", "t", "--version", "1", "Review", ...flags, "--new-worktree").kind).toBe("error");
  expect(cli("task", "create", "Review", "--name", "N", ...flags, "--cwd", "/tmp").kind).toBe("error");
  expect(cli("task", "pause", "t", "--event", "evt").kind).toBe("error");
  expect(cli("task", "run", "t", "--event", "evt")).toMatchObject({ op: "task/run", params: { event: "evt", request_id: "rid" } });
});

test("inspect one event, filter history and configure future events", () => {
  expect(cli("plugin", "events", "mail", "--key", "k", "--type", "received", "--source", "Inbox", "--event", "e")).toMatchObject({
    op: "plugin/events",
    params: { key: "k", source: "Inbox", type: "received", event: "e" },
  });
  expect(cli("plugin", "inbox", "mail", "received", "on", "--source", "Inbox", "--source", "archive")).toMatchObject({
    op: "plugin/inbox",
    params: { type: "received", enabled: true, sources: ["Inbox", "archive"], request_id: "rid" },
  });
  expect(cli("plugin", "inbox", "mail", "received", "off", "--request-id", "r")).toMatchObject({ params: { enabled: false, request_id: "r" } });
  expect(cli("plugin", "test", "mail", "received")).toMatchObject({ op: "plugin/send_test", params: { plugin: "mail", type: "received", request_id: "rid" } });
});

test("create and send attach every event and allow addressing a topic", () => {
  const refs = ["--event", "mail:e1", "--event", "notes:e2"];
  const events = [
    { plugin: "mail", id: "e1" },
    { plugin: "notes", id: "e2" },
  ];
  const op = "plugin/forward";
  expect(cli("send", "peer", "Review", ...refs)).toMatchObject({ op, params: { request_id: "rid", text: "Review", events, target: { kind: "session", session: "peer" } } });
  expect(cli("send", "--topic", "X", "Review", ...refs)).toMatchObject({ op, params: { events, target: { kind: "topic", topic: "X" } } });
  expect(cli("send", "--topic", "X", "Review")).toMatchObject({ op: "session/prompt", params: { topic: "X", parts: [{ text: "Review" }] } });
  expect(cli("create", "Review", "--agent", "codex", ...refs)).toMatchObject({ op, params: { events, text: "Review", target: { kind: "new_session", agent: "codex", place: { cwd: "/repo" } } } });
  expect(cli("create", "Check", ...refs, "--report", "off", "--wait")).toMatchObject({ call: { op, params: { report: false, report_wait: true } } });
  expect(cli("send", "--topic", "X", ...refs, "--report", "on", "--wait")).toMatchObject({ call: { op, params: { report: true, report_wait: true } } });
  expect(cli("create", "--terminal", ...refs).kind).toBe("error");
  expect(cli("send", "peer", "--event", "bad").kind).toBe("error");
});

test("event output and generated references show the trigger, receipts, confirmation and rules", () => {
  const json = { json: true, isTTY: false },
    tty = { json: false, isTTY: true };
  const get = JSON.parse(
    formatCliSuccess(
      "plugin/get",
      { manifest: { tools: [{ name: "send", confirm: true }, { name: "list" }], events: [{ type: "received" }] }, inbox: [{ type: "received" }], automations: [{ id: "t", types: event.types }] },
      json,
    ),
  );
  expect(get.manifest.tools.map((t: { confirm: boolean }) => t.confirm)).toEqual([true, false]);
  expect(get.manifest.events[0]).toMatchObject({ in_inbox: true, automations: [{ id: "t" }] });
  const list = JSON.parse(formatCliSuccess("plugin/events", { items: [{ entry: "in", session: "s", body: "Full" }] }, json));
  expect(list.items[0]).toMatchObject({ in_inbox: true, delivered_to: "s", body: "Full" });
  expect(formatCliSuccess("task/list", { items: [{ id: "t", triggers: [event] }] }, tty)).toContain("mail:received,changed");
  expect(formatCliSuccess("task/runs", { items: [{ event: { id: "e", title: "Invoice" } }] }, tty)).toContain("e Invoice");
  for (const doc of [renderSkillDoc(), renderCommandHelp(["plugin"])]) expect(doc).toContain("Approval pending");
  for (const doc of [renderHelpText(), renderSkillDoc()]) {
    for (const part of ["--event mail:received", "cove plugin test", "cove plugin inbox", "--topic", "--source"]) expect(doc).toContain(part);
  }
});

test("account selectors are consistent on plugin calls, history, log, tests, routes and triggers", () => {
  for (const flags of [["events"], ["logs"], ["test", "received"], ["inbox", "received", "on"], ["call", "send", "{}"]]) {
    const [verb, ...rest] = flags;
    expect(cli("plugin", verb!, "mail", ...rest, "--account", "Work")).toMatchObject({ params: { account: "Work" } });
  }
  expect(cli("task", "create", "Check", "--name", "Mail", "--event", "mail:received", "--account", "Work", "--topic", "Invoices")).toMatchObject({ params: { triggers: [{ account: "Work" }] } });
});
