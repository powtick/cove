// Devices and their roles: hub, node, clients (api.md §1.6). Agents and resources are reported by the node.
import { openEnum, TimestampSchema } from "@agent-bridge/protocol";
import * as z from "zod";

import {
  AgentFileStatusSchema,
  DeviceAgentSchema,
  InstallKindSchema,
  LoginKeychainSchema,
  OutboxErrorSchema,
  PlatformSchema,
  ResourcesSchema,
  UpdateTargetStateSchema,
} from "../../shared/schemas/device.js";
import { Id } from "./common.js";

export const ClientKindSchema = openEnum(["desktop", "ios"], "Kind of client app.");

export const ClientSchema = z
  .object({
    id: Id,
    kind: ClientKindSchema,
    app_version: z.string(),
    paired_at: TimestampSchema,
    last_seen_at: TimestampSchema.optional(),
    online: z.boolean(),
    current: z.boolean().describe("The client making this call."),
  })
  .describe("A paired client app on a device.");
export type Client = z.infer<typeof ClientSchema>;

export const DeviceSchema = z
  .object({
    id: Id,
    name: z.string().describe("Unique in the domain, ignoring case."),
    platform: PlatformSchema,
    arch: z.string().optional(),
    os_version: z.string().optional(),
    model: z.string().optional(),
    is_hub: z.boolean(),
    hub: z.object({ version: z.string(), install: InstallKindSchema }).optional(),
    node: z
      .object({
        host_id: Id.optional().describe("The ABP host id for this node in hosts/list."),
        version: z.string(),
        online: z.boolean(),
        last_seen_at: TimestampSchema.optional(),
        update: UpdateTargetStateSchema.optional().describe("This node's state in the domain's latest update round, including while offline. Pending targets are omitted."),
        update_error: z
          .string()
          .optional()
          .describe(
            "With update failed, why: download_failed, release_unavailable (the hub has no file for this platform), signature_invalid, rollback_start_failed (the new version did not start), update_unsupported, or another name a client does not know.",
          ),
        outbox_error: OutboxErrorSchema.optional(),
        agents: z.array(DeviceAgentSchema),
        agent_files: z.array(AgentFileStatusSchema).optional(),
        login_keychain: LoginKeychainSchema.optional().describe("Most recent terminal host check on a connected macOS node."),
      })
      .optional(),
    clients: z.array(ClientSchema),
    resources: ResourcesSchema.optional().describe("Latest sample; absent for client-only devices and offline nodes."),
    online: z.boolean(),
    last_seen_at: TimestampSchema.optional(),
    local: z.boolean().describe("The caller's own client runs on it."),
    version: z.int().min(1),
  })
  .describe("A physical device with its roles. No session counts: sessions are in the session list.");
export type Device = z.infer<typeof DeviceSchema>;
