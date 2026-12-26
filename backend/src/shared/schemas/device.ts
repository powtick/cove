// What a node reports about its device: resources, agents, update progress. Clients read the same shapes
// through `ops/` (docs/architecture/api.md §1.6), so they live here, below both.
import { openEnum, TimestampSchema } from "@agent-bridge/protocol";
import * as z from "zod";
import { MenuModelSchema } from "./model.js";

export const AgentFileStatusSchema = z.object({
  agent: z.string(),
  kind: openEnum(["hooks", "skill", "tools"], "The kind of managed agent file; `tools` is the entry for `cove mcp` where an agent reads it from a file."),
  state: openEnum(["ok", "repaired", "needs_repair", "conflict", "corrupt", "needs_trust", "skipped", "error"], "The result of checking or reconciling the file."),
  reason: z.string().optional(),
  manual_trust: z.boolean().optional().describe("The agent requires a one-time review of new hook definitions."),
});
export type AgentFileStatus = z.infer<typeof AgentFileStatusSchema>;

export const LoginKeychainSchema = z.object({
  state: openEnum(["readable", "unreadable", "no_desktop", "mismatch", "busy", "unverified"], "Login keychain access from a terminal on this node."),
  action: z.string().optional().describe("Recovery guidance when access could not be confirmed."),
});
export type LoginKeychain = z.infer<typeof LoginKeychainSchema>;

const Bytes = z.int().nonnegative();

export const ResourcesSchema = z
  .object({
    cpu: z.object({
      per_core: z.array(z.number().min(0).max(100)).describe("Use of each core, percent."),
      load: z.tuple([z.number().min(0), z.number().min(0), z.number().min(0)]).describe("Load average over 1, 5 and 15 minutes."),
    }),
    memory: z.object({ used_bytes: Bytes, total_bytes: Bytes }),
    disk: z.object({ used_bytes: Bytes, total_bytes: Bytes, free_bytes: Bytes }).describe("The volume Cove's data is on."),
    uptime_s: z.int().nonnegative(),
    sampled_at: TimestampSchema,
  })
  .describe("One resource sample of a device that runs a node. Only the latest is kept, in memory.");
export type Resources = z.infer<typeof ResourcesSchema>;

/** The login states this version knows; a newer node may report others, kept as `unknown`. */
export const AGENT_LOGIN_STATES = ["ok", "required", "expired", "unknown"] as const;
export const AgentLoginStateSchema = openEnum(AGENT_LOGIN_STATES, "Whether the agent is signed in on this device.", "unknown");

export const DeviceAgentSchema = z
  .object({
    agent: z.string().describe("ABP agent id."),
    name: z.string(),
    installed: z.boolean(),
    installable: z.boolean().describe("Cove knows how to install it on this device."),
    version: z.string().optional(),
    latest_version: z.string().optional().describe("The newest version its vendor offers, only when it is newer than the installed one. Absent when the node could not find out."),
    models: z.array(MenuModelSchema).optional(),
    login: z.object({
      state: AgentLoginStateSchema,
      method: z.string().optional().describe("How it is signed in (subscription, key, …), from the agent data table."),
      account: z.string().optional(),
      expires_at: TimestampSchema.optional(),
    }),
    setup: z
      .object({
        kind: openEnum(["install", "update", "login"], "What the setup terminal does."),
        session: z.string().describe("The setup terminal session."),
        pastes_code: z.boolean().optional().describe("The sign-in page hands back a code to type into this terminal."),
      })
      .optional()
      .describe("An install, update or login in progress in a setup terminal."),
    failed_setup: z
      .object({
        kind: openEnum(["install", "update"], "What failed."),
        session: z.string().describe("The setup terminal session it ran in."),
        output: z.string().describe("The end of its output as plain text; may be empty."),
      })
      .optional()
      .describe("The last install or update, when it failed. Kept until the next setup of this agent or until its version changes. Sign-ins are never reported."),
    finished_setup: z
      .object({ session: z.string().describe("The setup terminal session.") })
      .optional()
      .describe(
        "The last setup of this agent that ended, of any kind and however it ended. Kept until the next one ends. Absent while the node is offline, when none has ended since it started, and from older nodes.",
      ),
    checked_at: TimestampSchema,
  })
  .describe("An agent on a device, as the node last probed it.");
export type DeviceAgent = z.infer<typeof DeviceAgentSchema>;

/** A service supplies credentials, but still needs the agent installed on the target device. */
export function agentUnavailableReasons(agent: DeviceAgent, externalAuth = false): string[] {
  if (!agent.installed) return ["not_installed"];
  if (!externalAuth && (agent.login.state === "required" || agent.login.state === "expired")) return ["auth_required"];
  return [];
}

export const UpdateTargetStateSchema = openEnum(["pending", "updating", "done", "failed"], "Where one device is in an update round.");
export type UpdateTargetState = z.infer<typeof UpdateTargetStateSchema>;

export const OutboxErrorSchema = openEnum(["outbox_disk_full", "outbox_permission"], "Why the node cannot write its outbox.");
export type OutboxError = z.infer<typeof OutboxErrorSchema>;

export const PlatformSchema = openEnum(["macos", "linux", "windows", "ios", "ipados"], "Operating system of a device.");
export const InstallKindSchema = openEnum(["docker", "direct"], "How the hub or node is installed.");
