import * as z from "zod";

import { HookEndpointSchema } from "./hooks.js";

export const FramingSchema = z
  .enum(["json_lines", "jsonrpc_lines"])
  .describe(
    "How messages are framed on an agent connection: `json_lines` (one JSON value per line, recorded on the `sdk` channel) or `jsonrpc_lines` (one JSON-RPC 2.0 message per line, recorded on the `rpc` channel; the bridge pairs requests and responses).",
  );
export type Framing = z.infer<typeof FramingSchema>;

export const LaunchRequestSchema = z
  .object({
    abp_session: z.string().describe("ABP session id; goes into the hook request header or `ABP_SESSION_ID`."),
    cwd: z.string().optional().describe("Working directory, resolved by the product."),
    mode: z.enum(["new", "resume", "fork"]).describe("Start fresh, continue `native_session`, or fork it."),
    native_session: z.string().optional().describe("For `resume` and `fork`: the agent's own session id."),
    config: z.record(z.string(), z.string()).optional().describe("Launch settings (model, effort, mode, …)."),
    hooks: HookEndpointSchema.optional().describe("Optional connection details for the HTTP hook relay used by this launch."),
    args: z.array(z.string()).optional().describe("Extra arguments from the user, appended last."),
    env: z.record(z.string(), z.string()).optional().describe("Extra environment variables."),
  })
  .describe("What the adapter's `launch` gets.");
export type LaunchRequest = z.infer<typeof LaunchRequestSchema>;

export const LaunchSpecSchema = z
  .object({
    program: z.string().describe("Executable name or path."),
    args: z.array(z.string()).describe("Arguments."),
    env: z.record(z.string(), z.string()).describe("Environment variables to add (always `ABP_SESSION_ID`)."),
    cwd: z.string().optional().describe("Working directory."),
    framing: FramingSchema.optional().describe("Framing of the agent connection on stdin/stdout; absent for terminal launches."),
  })
  .describe(
    "What to run, as data. Where and how it runs is the product's choice; the product connects a PTY (terminal form) or stdin/stdout (structured forms). Never anything that writes the user's global configuration.",
  );
export type LaunchSpec = z.infer<typeof LaunchSpecSchema>;

/** Environment variable that carries the ABP session id into the agent process and its hook commands. */
export const ABP_SESSION_ENV = "ABP_SESSION_ID";
