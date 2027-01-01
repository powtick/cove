// Plugins as clients see them (docs/architecture/plugins.md).
import { openEnum, TimestampSchema } from "@agent-bridge/protocol";
import * as z from "zod";
import { Id, Version } from "./common.js";
import { CardBlockSchema } from "./plugin-card.js";
import { PluginAccountSchema, PluginActorSchema, PluginKey, PluginLinkSchema, PluginLoginStepSchema, PluginManifestSchema, PluginToolSchema } from "./plugin-manifest.js";

/** `starting` to `running` is the way up; the others say what stopped it, and what helps. */
export const PluginStateValues = z.enum(["needs_login", "needs_settings", "starting", "running", "login_expired", "failed", "disabled"]);
export type PluginState = z.infer<typeof PluginStateValues>;

export const PluginLoginSchema = z
  .object({
    id: Id,
    turn: z.int().min(1).describe("Counts the steps: an answer names the one it answers."),
    step: PluginLoginStepSchema.optional().describe("Absent while the plugin works on the last answer."),
    failure: openEnum(["other_account", "timed_out", "stopped"], "Why the sign-in cannot go on: it has to start over.").optional(),
    error: z.string().optional().describe("What was wrong with the last answer, in the plugin's words."),
  })
  .describe("A sign-in under way. Every client shows the same one.");
export type PluginLogin = z.infer<typeof PluginLoginSchema>;

export const PluginSchema = z.object({
  id: Id,
  kind: PluginKey.describe("The manifest's `id`: the same for every account of one service."),
  key: PluginKey.describe("The short name, unique in the domain. Its tools are `<key>__<tool>`."),
  name: z.string(),
  description: z.string(),
  icon: z.string().optional().describe("Fetched with `plugin/icon`; the same id is the same picture."),
  installed_version: z.string(),
  update: z.string().optional().describe("A newer version its library has."),
  library: Id.optional().describe("The library it came from; absent when it came from a folder."),
  account: PluginAccountSchema.optional(),
  accounts: z
    .array(
      z.object({
        id: Id,
        name: z.string(),
        slot: Id,
        state: openEnum(PluginStateValues.options, "This account's state."),
        version: Version,
        problem: z.string().optional(),
        login: PluginLoginSchema.optional(),
      }),
    )
    .optional(),
  adding: PluginLoginSchema.optional(),
  state: openEnum(PluginStateValues.options, "Whether it works, or what stops it."),
  problem: z.string().optional().describe("What is wrong, in the plugin's words. The plugin may still be running."),
  login: PluginLoginSchema.optional(),
  last_event_at: TimestampSchema.optional().describe("When it last received an event; only while its sign-in has expired, to say for how long nothing came."),
  tools: z.array(PluginToolSchema.pick({ name: true, title: true })).describe("What its tools are called: a session's step shows `<name> · <title>` for the MCP tool `<key>__<tool>`."),
  has_login: z.boolean(),
  has_settings: z.boolean(),
  created_at: TimestampSchema,
  version: Version,
});
export type Plugin = z.infer<typeof PluginSchema>;

/** A plugin that can be installed: from a library, or from an uploaded folder. */
export const PluginOfferSchema = z.object({
  path: z.string().describe("Its folder in the package; empty for the package itself."),
  icon: z.string().optional(),
  manifest: PluginManifestSchema,
});
export type PluginOffer = z.infer<typeof PluginOfferSchema>;

export const PluginLibrarySchema = z.object({
  id: Id,
  url: z.string(),
  name: z.string(),
  single: z.boolean().describe("The repository is one plugin, not a library: clients do not list it as one."),
  offers: z.array(PluginOfferSchema),
  skipped: z.array(z.object({ path: z.string(), reason: z.string() })).describe("Folders whose manifest cannot be used, and why."),
  checked_at: TimestampSchema,
});
export type PluginLibrary = z.infer<typeof PluginLibrarySchema>;

export const PluginSourceSchema = z.discriminatedUnion("from", [
  z.object({ from: z.literal("library"), library: Id, path: z.string() }),
  z.object({ from: z.literal("package"), package: z.string().min(1).describe("The uploaded `.tar.gz`: its `ref`."), path: z.string() }),
]);
export type PluginSource = z.infer<typeof PluginSourceSchema>;

export const PluginInboxRuleSchema = z.object({ type: Id, account: Id.optional(), sources: z.array(PluginAccountSchema).min(1).optional().describe("All sources if absent.") });
export type PluginInboxRule = z.infer<typeof PluginInboxRuleSchema>;

export const PluginEventSchema = z.object({
  id: Id,
  event_id: Id.optional().describe("Original event ID for the plugin’s tools. Use id for Cove operations."),
  plugin: Id,
  account: PluginAccountSchema.optional(),
  type: z.string(),
  at: TimestampSchema.describe("When it happened."),
  received_at: TimestampSchema,
  source: PluginAccountSchema.optional(),
  key: z.string().optional(),
  title: z.string(),
  summary: z.string().optional(),
  body: z.string().optional(),
  blocks: z
    .array(CardBlockSchema)
    .refine((blocks): boolean => blocks.every((b) => b.kind !== "choice"))
    .optional(),
  entry: Id.optional(),
  version: Version.optional(),
  session: Id.optional().describe("The latest session which received the event."),
  link: PluginLinkSchema.optional(),
  actor: PluginActorSchema.optional(),
  test: z.boolean().optional(),
});
export type PluginEvent = z.infer<typeof PluginEventSchema>;

/** The MCP server agents get the tools from; a tool there is `<key>__<tool>`. */
export const PLUGIN_TOOL_SERVER = "cove";

/** A tool an agent can call now. */
export const PluginToolEntrySchema = PluginToolSchema.extend({
  plugin: Id,
  plugin_key: PluginKey,
  plugin_name: z.string(),
  account: z.string().optional(),
});
export type PluginToolEntry = z.infer<typeof PluginToolEntrySchema>;
