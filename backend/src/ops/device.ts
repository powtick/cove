// Devices, nodes, clients and agents on a device (docs/architecture/api.md §3.4).
import { TimestampSchema } from "@agent-bridge/protocol";
import * as z from "zod";

import { defineOp } from "./define.js";
import { DeviceSchema, Empty, Id, pageParams, RequestId, Version, watchedPage } from "./types/index.js";

const Setup = z.object({ request_id: RequestId, device: Id, agent: z.string() });
const SetupResult = z.object({ session: Id.describe("A setup terminal; attach with `terminal/attach`.") });

export const DEVICE_OPS = {
  "device/list": defineOp({
    description: "Every device of the domain.",
    params: z.object({ ...pageParams }),
    result: watchedPage(DeviceSchema),
    callers: ["client", "cli"],
    paged: true,
    topic: "devices",
    milestone: "M1",
    audit: false,
  }),
  "device/get": defineOp({
    description: "One device.",
    params: z.object({ device: Id }),
    result: z.object({ device: DeviceSchema }),
    callers: ["client", "cli"],
    milestone: "M1",
    audit: false,
  }),
  "device/rename": defineOp({
    description: "Renames a device; names are unique in the domain, ignoring case.",
    params: z.object({ device: Id, name: z.string().min(1), version: Version }),
    result: z.object({ device: DeviceSchema }),
    errors: ["name_taken"],
    callers: ["client"],
    milestone: "M1",
    audit: true,
  }),
  "node/create_join": defineOp({
    description:
      "Joining a node: shell and PowerShell install commands (no secrets) and the one-time join token the script asks for on the new device's terminal (10 minutes, used once). The result is not kept for a repeated request_id.",
    params: z.object({ request_id: RequestId }),
    result: z.object({ command: z.string(), windows_command: z.string().optional(), token: z.string(), expires_at: TimestampSchema }),
    callers: ["client"],
    secret_result: true,
    milestone: "M7",
    audit: true,
  }),
  "node/remove": defineOp({
    description:
      "Revokes the node's credential and closes its live sessions: the node ends their agents, their unanswered interactions are cancelled and they are archived; their history stays on the hub. A repeated request_id answers what the first call got.",
    params: z.object({ request_id: RequestId, device: Id }),
    result: z.object({ ended_sessions: z.int().nonnegative() }),
    errors: ["is_hub_device"],
    callers: ["client"],
    milestone: "M7",
    audit: true,
  }),
  "client/revoke": defineOp({
    description: "Unpairs one of the caller's clients: revokes its credential, closes its connections, drops its push registration.",
    params: z.object({ client: Id }),
    result: Empty,
    errors: ["is_current_client"],
    callers: ["client"],
    milestone: "M1",
    audit: true,
  }),
  "client/create_pairing": defineOp({
    description: "A one-time pairing code (10 minutes, used once) and the link holding it, drawn as a QR code. A new client pairs with it. The result is not kept for a repeated request_id.",
    params: z.object({ request_id: RequestId }),
    result: z.object({ code: z.string(), link: z.string().describe("`connectLink()` with the code (`cove://connect?v=1&…&code=…`), drawn as the QR code."), expires_at: TimestampSchema }),
    callers: ["client"],
    secret_result: true,
    milestone: "M1",
    audit: true,
  }),
  "agent/install": defineOp({
    description: "Installs an agent in a setup terminal.",
    params: Setup,
    result: SetupResult,
    errors: ["not_installable", "setup_in_progress", "host_unreachable"],
    callers: ["client"],
    milestone: "M6",
    audit: true,
  }),
  "agent/update": defineOp({
    description: "Updates an installed agent with its own command, in a setup terminal. Running sessions keep the version they started with.",
    params: Setup,
    result: SetupResult,
    errors: ["not_installed", "not_installable", "setup_in_progress", "host_unreachable"],
    callers: ["client"],
    milestone: "M6",
    audit: true,
  }),
  "agent/login": defineOp({
    description: "Signs an agent in, in a setup terminal.",
    params: Setup,
    result: SetupResult,
    errors: ["not_installed", "login_not_supported", "setup_in_progress", "host_unreachable"],
    callers: ["client"],
    milestone: "M6",
    audit: true,
  }),
} as const;
