// The node ↔ hub control protocol on `/node` (docs/architecture/api.md §6). One JSON text message per frame,
// `{ type, id?, ... }`; a request carries `id` and is answered by `{ type: "<type>_result", id, ok, result | error }`.
import { JsonValueSchema } from "@agent-bridge/protocol";
import * as z from "zod";
import { PAGE_MAX_LIMIT } from "../shared/constants.js";
import { AgentFileStatusSchema, DeviceAgentSchema, LoginKeychainSchema, OutboxErrorSchema, ResourcesSchema, UpdateTargetStateSchema } from "../shared/schemas/device.js";
import { NetworkHostsSchema } from "../shared/schemas/network.js";
import { NodeErrorSchema, NodeFactsSchema } from "../shared/schemas/node.js";
import { ReportedWorkspaceSchema } from "./types/checkout.js";
import { Id } from "./types/common.js";
import { PluginSkillSchema } from "./types/plugin-manifest.js";

const Version = NodeFactsSchema.shape.node_version;

/** Requests the node sends; each is answered with a `<type>_result` frame. */
export const NODE_REQUESTS = {
  archived_sessions: {
    params: z.object({ sessions: z.array(Id).min(1).max(PAGE_MAX_LIMIT) }),
    result: z.object({ archived: z.array(Id).max(PAGE_MAX_LIMIT).describe("Only archived sessions belonging to the authenticated node.") }),
  },
  launch_params: {
    params: z.object({
      session: Id,
      launch_id: Id.optional().describe("From `launch.ext._cove.launch`: the hub's in-flight launch."),
    }),
    result: z.object({
      worktree: Id.optional().describe("The verified checkout or directory workspace ID selected for this launch."),
      subdir: z.string().optional().describe("Working directory relative to the workspace."),
      env: z.record(z.string(), z.string()),
      settings_file: z.record(z.string(), JsonValueSchema).optional().describe("Settings the launcher writes to a 0600 file (Claude Code `--settings`)."),
      scrub: z.array(z.string()).optional(),
      model_catalog: z.object({ models: z.array(z.record(z.string(), JsonValueSchema)) }).optional(),
      args: z.array(z.string()).optional(),
      tools: z.literal(true).optional().describe("The domain has plugin tools: the agent starts with `cove mcp`."),
      skills: z.array(PluginSkillSchema).optional().describe("The skills of the domain's plugins: the agent gets these and loses those of other plugins."),
    }),
  },
  cli_call: {
    params: z.object({
      identity: z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("session"), session: Id }).describe("The node matched the session id to a running local terminal."),
        z.object({ kind: z.literal("device") }).describe("A `cove` without a token in a terminal on this device."),
      ]),
      op: z.string().describe("Cove operation without the `_cove/` prefix, or a CLI-callable ABP method."),
      params: JsonValueSchema,
    }),
    result: JsonValueSchema.describe("The operation's result."),
  },
} as const;

/** Operations the hub hands to a node with `op_call`. */
export const NODE_OPS = [
  "worktree/create",
  "worktree/discard",
  "worktree/restore",
  "worktree/remove",
  "repo/add",
  "repo/move",
  "repo/remove",
  "repo/discover",
  "repo/branches",
  "fs/browse",
  "fs/search",
  "fs/list",
  "fs/read",
  "fs/write_chunk",
  "fs/write",
  "fs/trash",
  "fs/download",
  "fs/watch",
  "fs/unwatch",
  "fs/git_status",
  "fs/git_diff",
  "session/screen",
  "session/open",
  "agent/setup",
  "probe_agents",
  "doctor/run",
] as const;

/** Requests the hub sends; each is answered with a `<type>_result` frame. */
export const HUB_REQUESTS = {
  op_call: {
    params: z.object({ op: z.enum(NODE_OPS), params: JsonValueSchema, request_id: Id.optional() }),
    result: JsonValueSchema,
  },
  request_status: {
    params: z.object({ request_ids: z.array(Id) }).describe("After the node reconnects: requests dispatched to it whose result the hub lost (`unknown`)."),
    result: z.object({
      requests: z.array(
        z.object({ request_id: Id, state: z.enum(["done", "failed"]), result: JsonValueSchema.optional(), error: NodeErrorSchema.optional() }).describe("Only the ids the node remembers."),
      ),
    }),
  },
} as const;

/** A request frame: the params' own shape plus `type` and `id`, typed exactly (no index signature). */
function request<T extends string, S extends z.ZodRawShape>(type: T, params: z.ZodObject<S>) {
  return z.object({ ...params.shape, type: z.literal(type), id: Id });
}

function reply<T extends string, R extends z.ZodType>(type: T, result: R) {
  return z.discriminatedUnion("ok", [
    z.object({ type: z.literal(`${type}_result`), id: Id, ok: z.literal(true), result }),
    z.object({ type: z.literal(`${type}_result`), id: Id, ok: z.literal(false), error: NodeErrorSchema }),
  ]);
}

export const NodeToHubSchema = z.union([
  z.object({
    type: z.literal("hello"),
    lan_handoff: z.literal(true).optional(),
    protocol: z.object({ min: z.int().min(1), max: z.int().min(1) }),
    ...NodeFactsSchema.shape,
  }),
  z.object({ type: z.literal("host_addresses"), hosts: NetworkHostsSchema }),
  z.object({ type: z.literal("resources"), sample: ResourcesSchema }),
  z.object({ type: z.literal("agent_files"), files: z.array(AgentFileStatusSchema) }),
  z.object({ type: z.literal("login_keychain"), check: LoginKeychainSchema }),
  z.object({ type: z.literal("agents_probed"), agents: z.array(DeviceAgentSchema) }).describe("All agents; sent only when something changed."),
  z.object({ type: z.literal("worktrees"), workspaces: z.array(ReportedWorkspaceSchema) }).describe("All workspaces; sent when something changed."),
  z.object({ type: z.literal("outbox_state"), pending_bytes: z.int().nonnegative(), error: OutboxErrorSchema.optional() }),
  request("launch_params", NODE_REQUESTS.launch_params.params),
  request("archived_sessions", NODE_REQUESTS.archived_sessions.params),
  request("cli_call", NODE_REQUESTS.cli_call.params),
  z.object({ type: z.literal("fs_changed"), watch: Id, paths: z.array(z.string()) }),
  z.object({ type: z.literal("login_hint"), session: Id, kind: z.enum(["url", "device_code"]), url: z.string().optional(), code: z.string().optional() }),
  z.object({ type: z.literal("update_status"), round: Id.optional(), version: Version, state: UpdateTargetStateSchema, error: z.string().optional() }),
  reply("op_call", HUB_REQUESTS.op_call.result),
  reply("request_status", HUB_REQUESTS.request_status.result),
]);
export type NodeToHub = z.infer<typeof NodeToHubSchema>;

export const NodeWelcomeSchema = z.object({
  type: z.literal("welcome"),
  lan_handoff: z.literal(true).optional(),
  protocol: z.int().min(1).describe("The protocol version both use."),
  device_id: Id,
  device_name: z.string(),
  host_id: Id.describe("The node's ABP host id."),
  hub_version: Version,
  addrs: z.array(z.string()),
  lan_first: z.boolean().optional(),
  report_host_addresses: z.literal(true).optional(),
  resources_interval_s: z.int().min(1),
});

export const HubToNodeSchema = z.union([
  NodeWelcomeSchema,
  z.object({ type: z.literal("node_outdated"), min_version: Version }),
  z.object({ type: z.literal("node_removed") }),
  z.object({ type: z.literal("link_open"), link: Id, kind: z.enum(["bridge", "store"]) }),
  z.object({ type: z.literal("link_close"), link: Id }),
  request("op_call", HUB_REQUESTS.op_call.params),
  request("request_status", HUB_REQUESTS.request_status.params),
  z.object({ type: z.literal("resources_rate"), interval_s: z.int().min(1) }),
  z.object({ type: z.literal("update"), round: Id.optional(), version: Version, sha256: z.string().regex(/^[0-9a-f]{64}$/) }),
  z.object({ type: z.literal("addrs_changed"), addrs: z.array(z.string()), lan_first: z.boolean().optional(), fingerprint: z.string() }),
  z.object({ type: z.literal("credential_rotated"), credential: z.string() }),
  z.object({ type: z.literal("closing"), reason: z.literal("hub_restarting") }).describe("The hub closes the connection next."),
  reply("launch_params", NODE_REQUESTS.launch_params.result),
  reply("archived_sessions", NODE_REQUESTS.archived_sessions.result),
  reply("cli_call", NODE_REQUESTS.cli_call.result),
]);
export type HubToNode = z.infer<typeof HubToNodeSchema>;
