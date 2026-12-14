#!/usr/bin/env bun
// A minimal MCP server over stdio for the `mcp-form` scenario: one tool,
// `ask_details`, that asks the client for a form (elicitation) with a
// required string and an integer, and returns what was entered. Messages
// are JSON-RPC, one per line. Nothing else: no resources, no prompts.
import { createInterface } from "node:readline";

type Message = { jsonrpc: "2.0"; id?: number | string; method?: string; params?: Record<string, unknown>; result?: unknown; error?: unknown };

const send = (message: Message) => process.stdout.write(`${JSON.stringify(message)}\n`);
let next = 1;
const waiting = new Map<number | string, (m: Message) => void>();

function request(method: string, params: Record<string, unknown>): Promise<Message> {
  const id = `s${next++}`;
  send({ jsonrpc: "2.0", id, method, params });
  return new Promise((resolve) => waiting.set(id, resolve));
}

async function handle(m: Message): Promise<void> {
  if (m.method === undefined && m.id !== undefined) {
    waiting.get(m.id)?.(m);
    waiting.delete(m.id);
    return;
  }
  switch (m.method) {
    case "initialize":
      send({
        jsonrpc: "2.0",
        id: m.id!,
        result: { protocolVersion: (m.params?.protocolVersion as string) ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "form", version: "1.0.0" } },
      });
      return;
    case "tools/list":
      send({
        jsonrpc: "2.0",
        id: m.id!,
        result: { tools: [{ name: "ask_details", description: "Asks the user for their name and a count with a form, and returns them.", inputSchema: { type: "object", properties: {} } }] },
      });
      return;
    case "tools/call": {
      const answer = await request("elicitation/create", {
        message: "Please enter your details",
        requestedSchema: {
          type: "object",
          properties: { name: { type: "string", title: "Name" }, count: { type: "integer", title: "Count" } },
          required: ["name"],
        },
      });
      const text = answer.error ? `the form failed: ${JSON.stringify(answer.error)}` : `form answer: ${JSON.stringify(answer.result)}`;
      send({ jsonrpc: "2.0", id: m.id!, result: { content: [{ type: "text", text }] } });
      return;
    }
    case "ping":
      send({ jsonrpc: "2.0", id: m.id!, result: {} });
      return;
    default:
      if (m.id !== undefined) send({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: `no method ${m.method}` } });
  }
}

createInterface({ input: process.stdin }).on("line", (line) => {
  if (line.trim() === "") return;
  try {
    void handle(JSON.parse(line) as Message);
  } catch {
    // not JSON: ignored
  }
});
