// `cove mcp` over its lines: what an agent is offered, how a call goes to the hub, and what it reads when one fails.
import { describe, expect, test } from "bun:test";
import type { JsonObject, JsonValue } from "@agent-bridge/protocol";

import type { CliClientResult } from "../../src/cli/client.js";
import { McpServer } from "../../src/cli/mcp.js";
import { MCP_TOOLS_POLL_MS, MCP_TOOLS_WAIT_MS } from "../../src/shared/constants.js";
import { FakeClock, FakeScheduler, flushMicrotasks } from "../node/helpers.js";

const tool = (given: JsonObject = {}): JsonObject => ({
  plugin: "plg_1",
  plugin_key: "mail",
  plugin_name: "Mail",
  name: "send",
  title: "Send a message",
  description: "Sends one message.",
  access: "write",
  input_schema: { type: "object", properties: { to: { type: "string" } } },
  ...given,
});

function setup(entries: readonly JsonObject[] = [tool(), tool({ name: "find", title: "Find", access: "read", account: "me@example.com" })]) {
  const lines: JsonObject[] = [];
  const calls: { op: string; params: JsonObject; files?: readonly string[] }[] = [];
  const hub = { tools: { revision: "1", tools: [...entries] } as JsonObject, reply: { ok: true, result: { content: [{ type: "text", text: "sent" }] } } as CliClientResult, reachable: true };
  const scheduler = new FakeScheduler(new FakeClock());
  const server = new McpServer({
    version: "1.2.3",
    scheduler,
    newId: () => `r${calls.length}`,
    call: async (op, params, files) => {
      calls.push({ op, params, ...(files && { files }) });
      if (!hub.reachable) return { ok: false, error: { name: "host_unreachable", retryable: true } };
      return op === "plugin/tools" ? { ok: true, result: hub.tools } : hub.reply;
    },
    send: (line) => lines.push(JSON.parse(line)),
  });
  const ask = async (method: string, params: JsonValue = {}) => {
    await server.receive(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }));
    return lines.at(-1) as { result?: JsonObject; error?: JsonObject };
  };
  return { ask, calls, hub, lines, scheduler, server };
}

describe("cove mcp", () => {
  test("agrees on a protocol version and says what the tools are for", async () => {
    const { ask } = setup();
    expect((await ask("initialize", { protocolVersion: "2025-06-18" })).result).toMatchObject({ protocolVersion: "2025-06-18", serverInfo: { name: "cove", version: "1.2.3" } });
    const newest = (await ask("initialize", { protocolVersion: "1999-01-01" })).result;
    expect(newest).toMatchObject({ protocolVersion: "2025-11-25", capabilities: { tools: { listChanged: true } } });
    expect(newest?.instructions).toContain("mail__*: Mail");
  });

  test("lists each tool under its plugin's short name, with its account and whether it only reads", async () => {
    const { ask } = setup();
    expect((await ask("tools/list")).result?.tools).toEqual([
      {
        name: "mail__send",
        title: "Mail: Send a message",
        description: "Mail: Sends one message.",
        inputSchema: { type: "object", properties: { to: { type: "string" } } },
        annotations: { title: "Send a message", readOnlyHint: false },
      },
      expect.objectContaining({ name: "mail__find", description: "Mail (me@example.com): Sends one message.", annotations: { title: "Find", readOnlyHint: true } }),
    ]);
  });

  test("calls the tool through the hub, each call under its own id", async () => {
    const { ask, calls } = setup();
    await ask("tools/list");
    expect((await ask("tools/call", { name: "mail__send", arguments: { to: "a" } })).result).toEqual({ content: [{ type: "text", text: "sent" }] });
    await ask("tools/call", { name: "mail__send" });
    const [first, second] = calls.filter((call) => call.op === "plugin/call_tool");
    expect(first?.params).toMatchObject({ plugin: "plg_1", tool: "send", arguments: { to: "a" } });
    expect(first?.params.request_id).not.toBe(second?.params.request_id);
    expect((await ask("tools/call", { name: "mail__delete" })).error).toMatchObject({ code: -32602 });
  });

  test("after a timeout tells a write to be checked and a read to be repeated", async () => {
    const { ask, hub } = setup();
    await ask("tools/list");
    const text = async (name: string, error: JsonObject) => {
      hub.reply = { ok: false, error: { retryable: false, ...error } } as CliClientResult;
      const { result } = await ask("tools/call", { name });
      expect(result?.isError).toBe(true);
      return JSON.stringify(result?.content);
    };
    expect(await text("mail__send", { name: "plugin_timeout" })).toContain("check before you call this again");
    expect(await text("mail__find", { name: "plugin_timeout" })).toContain("can be called again");
    expect(await text("mail__send", { name: "invalid_arguments", reason: "to is missing" })).toContain("to is missing");
    expect(await text("mail__send", { name: "plugin_not_running", reason: "login_expired" })).toContain("login_expired");
  });

  test("announces changed tools once, and keeps the last ones while the hub is away", async () => {
    const { ask, hub, lines, scheduler } = setup();
    await ask("initialize");
    const before = lines.length;
    await scheduler.advanceBy(MCP_TOOLS_POLL_MS);
    expect(lines).toHaveLength(before);
    hub.tools = { revision: "2", tools: [tool()] };
    await scheduler.advanceBy(MCP_TOOLS_POLL_MS);
    expect(lines.at(-1)).toEqual({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
    hub.reachable = false;
    expect((await ask("tools/list")).result?.tools).toHaveLength(1);
  });

  test("does not hold an agent up for a slow hub, and announces the tools when they come", async () => {
    let answer: (result: CliClientResult) => void = () => undefined;
    const lines: JsonObject[] = [];
    const scheduler = new FakeScheduler(new FakeClock());
    const call = () => new Promise<CliClientResult>((resolve) => (answer = resolve));
    const server = new McpServer({ version: "1", scheduler, newId: () => "r", call, send: (line) => lines.push(JSON.parse(line)) });
    const listed = server.receive(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }));
    await scheduler.advanceBy(MCP_TOOLS_WAIT_MS);
    await listed;
    expect(lines).toEqual([{ jsonrpc: "2.0", id: 1, result: { tools: [] } }]);
    answer({ ok: true, result: { revision: "1", tools: [tool()] } });
    await flushMicrotasks();
    expect(lines.at(-1)).toEqual({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
  });

  test("answers what it does not know and stays silent for notifications", async () => {
    const { ask, lines, server } = setup();
    expect((await ask("resources/list")).error).toMatchObject({ code: -32601 });
    expect((await ask("ping")).result).toEqual({});
    const before = lines.length;
    await server.receive(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }));
    expect(lines).toHaveLength(before);
    await server.receive("{nope");
    expect(lines.at(-1)).toMatchObject({ id: null, error: { code: -32700 } });
  });
});

test("MCP documents local paths and moves file arguments out of the hub params in stable order", async () => {
  const file = { type: "string", format: "file" };
  const { ask, calls } = setup([tool({ input_schema: { type: "object", properties: { docs: { type: "array", items: file }, copy: file } } })]);
  expect(JSON.stringify((await ask("tools/list")).result)).toContain("relative to the session directory");
  const send = (docs: string[]) => ask("tools/call", { name: "mail__send", arguments: { docs, copy: "/tmp/copy" } });
  await send(["file.pdf", "二.bin"]);
  expect(calls.at(-1)).toMatchObject({ files: ["/tmp/copy", "file.pdf", "二.bin"], params: { arguments: { copy: "0", docs: ["1", "2"] } } });
  expect((await send(Array(10).fill("a"))).result?.isError).toBe(true);
  expect(calls.filter((c) => c.op === "plugin/call_tool")).toHaveLength(1);
});
