// `cove mcp`: the plugins' tools as an MCP server on standard input and output (docs/architecture/plugins.md §4). An
// agent Cove starts runs one for its session; every call goes through the node to the hub. Pure: lines, calls, time
// and ids are handed in.
import { isJsonObject, type JsonObject, type JsonValue, JsonValueSchema } from "@agent-bridge/protocol";

import { OPS, type PluginToolEntry } from "../ops/index.js";
import type { Scheduler, TimerHandle } from "../platform/clock.js";
import { MCP_TOOLS_POLL_MS, MCP_TOOLS_WAIT_MS } from "../shared/constants.js";
import { runDetached } from "../shared/detached.js";
import type { CliClientResult } from "./client.js";

/** Newest first. A client that asks for one of these gets it; any other gets the newest. */
const PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const ERROR = { parse: -32700, methodNotFound: -32601, invalidParams: -32602 } as const;

export interface McpPorts {
  readonly version: string;
  readonly scheduler: Scheduler;
  readonly newId: () => string;
  call(op: string, params: JsonObject): Promise<CliClientResult>;
  send(line: string): void;
}

interface Tools {
  readonly revision: string;
  readonly entries: readonly PluginToolEntry[];
}

const nameOf = (tool: PluginToolEntry) => `${tool.plugin_key}__${tool.name}`;

function describe(tool: PluginToolEntry): JsonObject {
  const from = tool.account === undefined ? tool.plugin_name : `${tool.plugin_name} (${tool.account})`;
  return {
    name: nameOf(tool),
    title: `${tool.plugin_name}: ${tool.title}`,
    description: `${from}: ${tool.description}`,
    inputSchema: { type: "object", ...tool.input_schema },
    annotations: { title: tool.title, readOnlyHint: tool.access === "read" },
  };
}

/**
 * What an agent reads about the server before anything else. When to use a plugin comes first and on the first line:
 * Codex shows no more than that, and names skills without what they say once there are many of them.
 */
function instructions(tools: Tools): string {
  const plugins = new Map(tools.entries.map((tool) => [tool.plugin_key, tool]));
  const uses = [...plugins].flatMap(([key, { plugin_use: use }]) => (use === undefined ? [] : [`${key}__*: ${use}`]));
  const lines = [...plugins].map(([key, tool]) => `- ${key}__*: ${tool.account === undefined ? tool.plugin_name : `${tool.plugin_name}, account ${tool.account}`}`);
  return [[...uses, "Tools of the services connected to this Cove domain. The part before the two underscores names the service."].join(" "), ...lines].join("\n");
}

/** What the agent reads when a call did not get to an answer, with what to do about it. */
function failure(error: { readonly name: string; readonly message?: string | undefined; readonly reason?: unknown }, write: boolean): string {
  const reason = typeof error.reason === "string" ? error.reason : undefined;
  switch (error.name) {
    case "plugin_timeout":
    case "result_unknown":
      return write ? "No answer in time. It may have happened all the same: check before you call this again." : "No answer in time. This tool only reads, so it can be called again.";
    case "invalid_arguments":
      return `The arguments do not fit: ${reason ?? "see the tool's schema"}`;
    case "plugin_not_running":
      return `This plugin cannot answer now (${reason ?? "stopped"}). Ask the user to look at it under Plugins in Cove.`;
    case "host_unreachable":
      return "Cove's hub cannot be reached right now. Try again later.";
    default:
      return `Cove refused the call: ${error.name}${error.message === undefined ? "" : ` (${error.message})`}`;
  }
}

export class McpServer {
  readonly #ports: McpPorts;
  #tools: Tools = { revision: "", entries: [] };
  #poll: TimerHandle | undefined;

  constructor(ports: McpPorts) {
    this.#ports = ports;
  }

  async receive(line: string): Promise<void> {
    if (line.trim() === "") return;
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      return this.#write({ id: null, error: { code: ERROR.parse, message: "not JSON" } });
    }
    // Answers and notifications of the client need no answer; nothing here depends on them.
    if (!isJsonObject(message) || typeof message.method !== "string" || message.id === undefined) return;
    const params = isJsonObject(message.params) ? message.params : {};
    const answer = await this.#answer(message.method, params);
    this.#write({ id: message.id, ...answer });
  }

  close(): void {
    this.#poll?.cancel();
  }

  async #answer(method: string, params: JsonObject): Promise<JsonObject> {
    switch (method) {
      case "initialize": {
        await this.#settle();
        this.#poll ??= this.#ports.scheduler.scheduleEvery(() => runDetached("mcp_tools", this.#look()), MCP_TOOLS_POLL_MS);
        const asked = params.protocolVersion;
        return {
          result: {
            protocolVersion: typeof asked === "string" && PROTOCOLS.includes(asked) ? asked : (PROTOCOLS[0] ?? ""),
            capabilities: { tools: { listChanged: true } },
            serverInfo: { name: "cove", title: "Cove", version: this.#ports.version },
            instructions: instructions(this.#tools),
          },
        };
      }
      case "ping":
        return { result: {} };
      case "tools/list":
        await this.#settle();
        return { result: { tools: this.#tools.entries.map(describe) } };
      case "tools/call":
        return this.#call(params);
      default:
        return { error: { code: ERROR.methodNotFound, message: `no ${method}` } };
    }
  }

  async #call(params: JsonObject): Promise<JsonObject> {
    const tool = this.#tools.entries.find((one) => nameOf(one) === params.name);
    if (tool === undefined) return { error: { code: ERROR.invalidParams, message: `there is no tool ${String(params.name)}` } };
    const args = isJsonObject(params.arguments) ? params.arguments : {};
    const reply = await this.#ports.call("plugin/call_tool", { request_id: this.#ports.newId(), plugin: tool.plugin, tool: tool.name, arguments: args });
    if (reply.ok) return { result: reply.result };
    return { result: { content: [{ type: "text", text: failure(reply.error, tool.access !== "read") }], isError: true } };
  }

  /** Reads the tools; while the hub cannot be asked, the last ones stay. True when they changed. */
  async #refresh(): Promise<boolean> {
    const reply = await this.#ports.call("plugin/tools", {});
    const parsed = reply.ok ? OPS["plugin/tools"].result.safeParse(reply.result) : undefined;
    if (!parsed?.success || parsed.data.revision === this.#tools.revision) return false;
    this.#tools = { revision: parsed.data.revision, entries: parsed.data.tools };
    return true;
  }

  /** The tools as they are now. A hub that is slow to answer does not hold the agent up: what it says later is announced. */
  async #settle(): Promise<void> {
    let waiting = true;
    const asked = this.#refresh().then((changed) => {
      if (changed && !waiting) this.#announce();
    });
    await new Promise<void>((resolve) => {
      const timer = this.#ports.scheduler.scheduleOnce(resolve, MCP_TOOLS_WAIT_MS);
      runDetached(
        "mcp_tools",
        asked.finally(() => {
          timer.cancel();
          resolve();
        }),
      );
    });
    waiting = false;
  }

  async #look(): Promise<void> {
    if (await this.#refresh()) this.#announce();
  }

  #announce(): void {
    this.#write({ method: "notifications/tools/list_changed" });
  }

  #write(message: { readonly [key: string]: JsonValue }): void {
    this.#ports.send(JSON.stringify(JsonValueSchema.parse({ jsonrpc: "2.0", ...message })));
  }
}
