/**
 * The adapter contract of the Agent Bridge Protocol.
 *
 * Everything one agent needs is declared once with {@link defineAgent}: its
 * versions, the capabilities it offers and what each depends on, and one
 * facet per access form. A facet is pure translation: raw sources (hooks,
 * session record files, OSC 7501, the screen) and a decoder for raw records
 * → events; step machines for input; launch, install and trust plans as
 * data. The bridge resolves capabilities per session with
 * {@link resolveProfile}; adapters never write narrowing logic.
 *
 * Nothing here runs a process, reads a file or opens a connection.
 */

export * from "./background.js";
export * from "./decoder.js";
export * from "./decoder-core.js";
export * from "./define.js";
export * from "./diagnostics.js";
export * from "./hook-file.js";
export * from "./hooks.js";
export * from "./input.js";
export * from "./input-ledger.js";
export * from "./launch.js";
export * from "./manifest.js";
export * from "./pieces.js";
export * from "./queue.js";
export * from "./resolve.js";
export * from "./screen.js";
export * from "./sources.js";
export * from "./steps.js";
export * from "./task-menu.js";
export * from "./terminal.js";
export * from "./transcript.js";
export * from "./verified-input.js";

import { DiagnosticSchema } from "./diagnostics.js";
import { HookDecisionSchema, HookEndpointSchema, HookIdentitySchema, HookTargetSchema, InstallPlanSchema, RequiredHookSchema } from "./hooks.js";
import { FramingSchema, LaunchRequestSchema, LaunchSpecSchema } from "./launch.js";
import { ManifestSchema, SupportStatusSchema, VersionRangeSchema, VersionSourceSchema } from "./manifest.js";
import { ProfileSchema } from "./resolve.js";
import { ScreenStateSchema } from "./screen.js";
import { TerminalQuirksSchema } from "./terminal.js";

/** Adapter-side data shared across languages, by name. */
export const ADAPTER_SCHEMAS = {
  Diagnostic: DiagnosticSchema,
  Framing: FramingSchema,
  HookDecision: HookDecisionSchema,
  HookEndpoint: HookEndpointSchema,
  HookIdentity: HookIdentitySchema,
  HookTarget: HookTargetSchema,
  InstallPlan: InstallPlanSchema,
  LaunchRequest: LaunchRequestSchema,
  LaunchSpec: LaunchSpecSchema,
  Manifest: ManifestSchema,
  Profile: ProfileSchema,
  RequiredHook: RequiredHookSchema,
  ScreenState: ScreenStateSchema,
  SupportStatus: SupportStatusSchema,
  TerminalQuirks: TerminalQuirksSchema,
  VersionRange: VersionRangeSchema,
  VersionSource: VersionSourceSchema,
} as const;
