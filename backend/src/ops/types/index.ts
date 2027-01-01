// Shared types of the `_cove` operations, one file per domain (docs/architecture/api.md §1.6).

export { type TerminalDisplay, TerminalDisplaySchema } from "@agent-bridge/protocol";
export type { AgentFileStatus, CoveWorkspace, DeviceAgent, Resources, UpdateTargetState, Worktree } from "../../shared/schemas/index.js";
export { AgentFileStatusSchema, CoveWorkspaceSchema, DeviceAgentSchema, ResourcesSchema, UpdateTargetStateSchema, WorktreeSchema } from "../../shared/schemas/index.js";
export * from "./actor.js";
export * from "./cancel-reason.js";
export { checkoutOf } from "./checkout.js";
export * from "./common.js";
export * from "./device.js";
export * from "./domain.js";
export * from "./inbox.js";
export * from "./plugin.js";
export * from "./plugin-card.js";
export * from "./plugin-files.js";
export * from "./plugin-manifest.js";
export type { PluginSettings } from "./plugin-settings.js";
export * from "./provider.js";
export * from "./session.js";
export * from "./switch-reason.js";
export * from "./task.js";
export * from "./topic.js";
export * from "./worktree.js";
