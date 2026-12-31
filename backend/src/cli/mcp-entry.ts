// Runs `cove mcp` on this process's standard input and output.

import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import type { JsonObject } from "@agent-bridge/protocol";

import { systemScheduler } from "../platform/clock.js";
import { runDetached } from "../shared/detached.js";
import { cliSocketPath } from "../shared/node-socket.js";
import { CliSocketClient } from "./client.js";
import { McpServer } from "./mcp.js";

export async function runMcp(env: { readonly nodeDir: string; readonly sessionId?: string | undefined; readonly version: string }): Promise<number> {
  const client = new CliSocketClient({ socketPath: cliSocketPath(env.nodeDir) });
  let sessionId = env.sessionId;
  const call = async (op: string, params: JsonObject, files?: readonly string[]) => {
    const reply = await client.call({ op, params, ...(files && { files: sessionId ? files : files.map((path) => resolve(path)) }), ...(sessionId === undefined ? {} : { sessionId }) });
    // An agent's shared server can outlive the session it was started in: from then on the device is the caller.
    if (files || reply.ok || reply.error.name !== "invalid_credentials" || sessionId === undefined) return reply;
    sessionId = undefined;
    return client.call({ op, params });
  };
  const server = new McpServer({ version: env.version, scheduler: systemScheduler, newId: randomUUID, call, send: (line) => process.stdout.write(`${line}\n`) });
  let rest = "";
  const decoder = new TextDecoder();
  for await (const chunk of process.stdin) {
    const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) runDetached("mcp_request", server.receive(line));
  }
  server.close();
  return 0;
}
