// What a plugin says about itself: `cove-plugin.json`, a library's `cove-library.json`, and the messages of the
// plugin protocol that carry user-visible data (docs/architecture/plugin-protocol.md). Unknown fields are ignored.
import { JsonObjectSchema, JsonValueSchema, openEnum } from "@agent-bridge/protocol";
import * as z from "zod";
import {
  CARD,
  PLUGIN_EVENT_BODY_MAX_CHARS,
  PLUGIN_EVENT_SUMMARY_MAX_CHARS,
  PLUGIN_EVENT_TITLE_MAX_CHARS,
  PLUGIN_FIELDS_MAX,
  PLUGIN_ID_MAX_CHARS,
  PLUGIN_MANIFEST_SCHEMA,
  PLUGIN_TEXT_MAX_CHARS,
  PLUGIN_TOOL_NAME_MAX_CHARS,
} from "../../shared/constants.js";
import { pluginFileFields } from "./plugin-files.js";

const Text = z.string().trim().min(1).max(PLUGIN_TEXT_MAX_CHARS);
const Slug = z
  .string()
  .regex(/^[a-z][a-z0-9_]*$/)
  .max(PLUGIN_TOOL_NAME_MAX_CHARS);

/** A plugin's id and the short name an installed one is called by. No underscore: `<key>__<tool>` splits at the first two. */
export const PluginKey = z
  .string()
  .regex(/^[a-z][a-z0-9-]*$/)
  .max(PLUGIN_ID_MAX_CHARS);

export const PluginOptionSchema = z.object({ value: z.string().min(1), label: z.string().min(1) });
export type PluginOption = z.infer<typeof PluginOptionSchema>;

export const PluginConfigFieldKind = z.enum(["text", "list", "switch", "select"]);
export const PluginConfigFieldSchema = z.object({
  key: Slug,
  label: Text,
  type: openEnum(PluginConfigFieldKind.options, "How it is edited."),
  required: z.boolean().optional(),
  options: z.array(PluginOptionSchema).max(PLUGIN_FIELDS_MAX).optional().describe("The choices of a `select` that never change. Without them Cove asks the plugin (`config/options`)."),
});
export type PluginConfigField = z.infer<typeof PluginConfigFieldSchema>;

export const PluginEventTypeSchema = z.object({
  type: Slug,
  name: Text,
  source_name: Text.optional().describe("What a source is called: a group, a repository."),
  key_name: Text.optional().describe("What the events with one key have in common: a thread, a pull request."),
  actor: openEnum(["person", "team", "none"], "Who causes such an event.").optional(),
  prompt: z.string().optional().describe("The instruction suggested when this event starts an agent."),
  sample: JsonObjectSchema.optional().describe("One whole event, sent as the test event."),
});
export type PluginEventType = z.infer<typeof PluginEventTypeSchema>;

export const PluginToolSchema = z.object({
  name: Slug,
  title: Text,
  description: z.string().trim().min(1),
  access: openEnum(["read", "write"], "`read` changes nothing outside; everything else, and nothing said, counts as a write.").optional(),
  choices: z.array(z.string().min(1).max(CARD.id)).max(CARD.blocks).optional(),
  confirm: z.boolean().optional().describe("Each agent or CLI call needs a separate decision in the app."),
  input_schema: JsonObjectSchema.describe("JSON Schema of the arguments, as in MCP."),
});
export type PluginTool = z.infer<typeof PluginToolSchema>;

export function choiceProperty(tool: PluginTool, id: string) {
  if (pluginFileFields(tool.input_schema).has(id)) return;
  const props = tool.input_schema.properties;
  if (!props || typeof props !== "object" || Array.isArray(props) || !Object.hasOwn(props, id) || id === "__proto__") return;
  const p = props[id];
  if (!p || typeof p !== "object" || Array.isArray(p)) return;
  if (p.type === "string") return { multi: false, minimum: 1 };
  const items = p.items;
  if (p.type === "array" && items && typeof items === "object" && !Array.isArray(items) && items.type === "string") return { multi: true, minimum: typeof p.minItems === "number" ? p.minItems : 0 };
}
function unique<T>(items: readonly T[], key: (item: T) => string): boolean {
  return new Set(items.map(key)).size === items.length;
}

export const PluginManifestSchema = z.object({
  schema: z.literal(PLUGIN_MANIFEST_SCHEMA),
  id: PluginKey,
  name: Text,
  description: Text,
  icon_ground: z
    .string()
    .regex(/^#[a-fA-F0-9]{6}$/)
    .optional(),
  icon: z.string().min(1).optional().describe("A square PNG in the plugin's folder."),
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  cove: z
    .string()
    .regex(/^\d+\.\d+\.\d+$/)
    .optional()
    .describe("The oldest hub it runs on."),
  server: z.array(z.string().min(1)).min(1).describe("The command, from the plugin's folder. `bun` is the one inside Cove."),
  runs_on: z.literal("hub").optional(),
  skill: z.string().min(1).optional().describe("A `SKILL.md` in the plugin's folder: when and how agents use its tools."),
  hosts: z.array(z.string().min(1)).max(PLUGIN_FIELDS_MAX).default([]).describe("The addresses it uses, for people to read; Cove does not enforce them."),
  login: z.boolean().default(false),
  config: z
    .array(PluginConfigFieldSchema)
    .max(PLUGIN_FIELDS_MAX)
    .refine((fields) => unique(fields, (field) => field.key))
    .default([]),
  events: z
    .array(PluginEventTypeSchema)
    .max(PLUGIN_FIELDS_MAX)
    .refine((events) => unique(events, (event) => event.type))
    .default([]),
  tools: z
    .array(
      PluginToolSchema.refine(
        (t) => !t.choices || (t.confirm && unique(t.choices, (k) => k) && t.choices.every((id) => choiceProperty(t, id))),
        "choices must name distinct string or string-array properties of a confirmed tool",
      ),
    )
    .max(PLUGIN_FIELDS_MAX)
    .refine((tools) => unique(tools, (tool) => tool.name))
    .default([]),
});
export type PluginManifest = z.infer<typeof PluginManifestSchema>;

export const PluginLibraryFileSchema = z.object({ schema: z.literal(PLUGIN_MANIFEST_SCHEMA), name: Text });

/** Too long is cut, not refused: one long message must not stop the ones after it. */
function clipped(max: number) {
  return z.string().transform((text) => (text.length > max ? `${text.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, "")}…` : text));
}

export const PluginAccountSchema = z.object({ id: z.string().min(1), name: z.string().min(1), account: z.string().optional().describe("Provider account ID on a source selector.") });
export type PluginAccount = z.infer<typeof PluginAccountSchema>;

export const PluginLinkSchema = z.object({ label: z.string().min(1), url: z.string().regex(/^https?:\/\//) });
export const PluginActorSchema = PluginAccountSchema.extend({ me: z.boolean().optional(), trusted: z.boolean().optional() });

/** One event as a plugin sends it. */
export const PluginEventInputSchema = z.object({
  id: z.string().min(1).describe("The same for the same event however often it is sent."),
  cursor: z.string().optional().describe("Where to go on after this event."),
  at: z.iso.datetime({ offset: true }),
  type: Slug,
  source: PluginAccountSchema.optional().describe("Without one the whole account is the source."),
  key: z.string().min(1).optional(),
  title: clipped(PLUGIN_EVENT_TITLE_MAX_CHARS).refine((title) => title.trim() !== ""),
  summary: clipped(PLUGIN_EVENT_SUMMARY_MAX_CHARS).optional(),
  body: clipped(PLUGIN_EVENT_BODY_MAX_CHARS).optional(),
  blocks: JsonValueSchema.optional().describe("Optional read-only blocks. Invalid blocks fall back to the body."),
  link: PluginLinkSchema.optional().catch(undefined),
  actor: PluginActorSchema.optional(),
});
export type PluginEventInput = z.output<typeof PluginEventInputSchema>;

export const PluginLoginFieldSchema = z.object({
  key: Slug,
  label: Text,
  type: openEnum(["text", "password"], "`password` is hidden while typing.").optional(),
  required: z.boolean().optional(),
});

/** What a person has to do next; Cove draws it on both clients. */
export const PluginLoginStepSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("form"), title: Text.optional(), fields: z.array(PluginLoginFieldSchema).min(1).max(PLUGIN_FIELDS_MAX) }),
  z.object({
    kind: z.literal("page"),
    url: z.string().regex(/^https?:\/\//),
    code: z.string().min(1).optional().describe("Shown next to the page, to type in there."),
    paste: Text.optional().describe("The page gives something back: the label of the field it is pasted into."),
  }),
  z.object({ kind: z.literal("qr"), content: z.string().min(1), hint: Text.optional() }),
]);
export type PluginLoginStep = z.infer<typeof PluginLoginStepSchema>;

/** A plugin's skill on its way to the agents. */
export const PluginSkillSchema = z.object({ plugin: PluginKey.describe("The plugin's short name."), text: z.string().describe("Its `SKILL.md`.") });
export type PluginSkill = z.infer<typeof PluginSkillSchema>;

/** A tool's result, as MCP has it. */
export const PluginToolResultSchema = z.object({
  content: z.array(
    z.discriminatedUnion("type", [z.object({ type: z.literal("text"), text: z.string() }), z.object({ type: z.literal("image"), data: z.string().describe("Base64."), mimeType: z.string() })]),
  ),
  isError: z.boolean().optional(),
});
export type PluginToolResult = z.infer<typeof PluginToolResultSchema>;
