// Plugins: installing them, signing in, what they send and what agents call (docs/architecture/plugins.md).
import { FirstInputSchema, JsonObjectSchema } from "@agent-bridge/protocol";
import * as z from "zod";

import { defineOp } from "./define.js";
import { SESSION_OPS } from "./session.js";
import { TOPIC_OPS } from "./topic.js";
import {
  cardSelections,
  Empty,
  Id,
  PluginAccountSchema,
  PluginApprovalResultSchema,
  PluginEventSchema,
  PluginInboxRuleSchema,
  PluginKey,
  PluginLibrarySchema,
  PluginManifestSchema,
  PluginOfferSchema,
  PluginOptionSchema,
  PluginSchema,
  PluginSourceSchema,
  PluginToolEntrySchema,
  PluginToolResultSchema,
  page,
  pageParams,
  RequestId,
  TopicNameSchema,
  Version,
  watchedPage,
} from "./types/index.js";

const read = { module: "plugins", callers: ["client", "cli"], milestone: "M5", audit: false } as const;
const write = { module: "plugins", callers: ["client", "cli"], milestone: "M5", audit: true } as const;
const app = { ...write, callers: ["client"] } as const;

const Ref = Id.describe("The plugin's id or short name.");
const PluginResult = z.object({ plugin: PluginSchema });
const Settings = JsonObjectSchema.describe("By field key: a string (`text`, `select`), a boolean (`switch`) or a list of strings (`list`).");

const destinations = z.object({
  has_sessions: z.boolean(),
  has_topics: z.boolean(),
  previous: z
    .object({
      kind: z.enum(["session", "topic"]),
      id: Id,
      title: z.string(),
      agent: Id.optional(),
      device: z.string().optional(),
      repo: z.string().optional(),
      lead: Id.optional(),
    })
    .nullable(),
});

const launch = SESSION_OPS["session/create"].params.omit({ request_id: true, first_input: true, form: true, report: true, report_wait: true });
const destination = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("session"), session: Id }),
  z.strictObject({ kind: z.literal("topic"), topic: Id }),
  launch.extend({ kind: z.literal("new_session") }).strict(),
  TOPIC_OPS["topic/start"].params
    .omit({ request_id: true, first_input: true, form: true })
    .extend({ kind: z.literal("new_topic"), topic_name: TopicNameSchema.optional() })
    .strict(),
]);

export const PLUGIN_OPS = {
  "plugin/list": defineOp({
    description: "The domain's plugins.",
    params: z.object({ ...pageParams }),
    result: watchedPage(PluginSchema),
    ...read,
    paged: true,
    topic: "plugins",
  }),
  "plugin/get": defineOp({
    description: "One plugin, its manifest and its settings.",
    params: z.object({ plugin: Ref, account: Id.optional() }),
    result: PluginResult.extend({
      manifest: PluginManifestSchema,
      settings: Settings,
      inbox: z.array(PluginInboxRuleSchema).optional(),
      automations: z.array(z.object({ id: Id, name: z.string(), types: z.array(z.string()) })).optional(),
      has_data: z.boolean().optional().describe("It has something in its data folder."),
    }),
    ...read,
  }),
  "plugin/icon": defineOp({
    description: "A plugin's picture.",
    params: z.object({ icon: Id }),
    result: z.object({ png: z.string().describe("Base64.") }),
    ...read,
    callers: ["client"],
  }),
  "plugin/library_list": defineOp({
    description: "The plugin libraries added to the domain, with the plugins each has.",
    params: z.object({ ...pageParams }),
    result: page(PluginLibrarySchema),
    ...read,
    paged: true,
  }),
  "plugin/library_add": defineOp({
    description: "Adds a public repository by its address: a plugin library, or one plugin. Adding it again reads it again.",
    params: z.object({ request_id: RequestId, url: z.string().trim().min(1) }),
    result: z.object({ library: PluginLibrarySchema }),
    errors: ["library_unreachable", "plugin_invalid"],
    ...write,
  }),
  "plugin/library_refresh": defineOp({
    description: "Reads a library's repository again.",
    params: z.object({ library: Id }),
    result: z.object({ library: PluginLibrarySchema }),
    errors: ["library_unreachable", "plugin_invalid"],
    ...app,
  }),
  "plugin/library_remove": defineOp({
    description: "Forgets a library. Its installed plugins stay, without updates.",
    params: z.object({ library: Id }),
    result: Empty,
    ...app,
  }),
  "plugin/preview": defineOp({
    description: "Reads an uploaded folder: the plugins in it, before anything is installed.",
    params: z.object({ package: z.string().min(1).describe("The uploaded `.tar.gz`: its `ref`.") }),
    result: z.object({ package: z.string().describe("The same `ref`, to install from."), offers: z.array(PluginOfferSchema) }),
    errors: ["plugin_invalid", "attachment_too_large"],
    ...read,
  }),
  "plugin/install": defineOp({
    description: "Installs a plugin and starts it. It runs on the hub as the hub's own user.",
    params: z.object({ request_id: RequestId, source: PluginSourceSchema, key: PluginKey.optional().describe("Its short name; by default the manifest's id. Cannot be changed later.") }),
    result: PluginResult,
    errors: ["name_taken", "plugin_invalid", "plugin_failed", "library_unreachable", "attachment_too_large"],
    ...write,
  }),
  "plugin/upgrade": defineOp({
    description: "Installs another version of a plugin, by default its library's. If that does not start, the one before goes on.",
    params: z.object({ request_id: RequestId, plugin: Ref, source: PluginSourceSchema.optional() }),
    result: PluginResult,
    errors: ["plugin_invalid", "plugin_failed", "library_unreachable", "attachment_too_large"],
    ...write,
  }),
  "plugin/update": defineOp({
    description: "Changes a plugin's settings, or turns it off and on. It restarts with the new settings.",
    params: z.object({
      plugin: Ref,
      account: Id.optional(),
      version: Version,
      settings: Settings.optional(),
      enabled: z.boolean().optional(),
      inbox: PluginInboxRuleSchema.extend({ enabled: z.boolean() }).optional(),
    }),
    result: PluginResult,
    errors: ["invalid_settings"],
    ...app,
  }),
  "plugin/config_options": defineOp({
    description: "The choices of one setting, asked of the plugin. Empty when it has none to offer.",
    params: z.object({ plugin: Ref, account: Id.optional(), key: z.string().min(1) }),
    result: z.object({ options: z.array(PluginOptionSchema) }),
    errors: ["plugin_not_running", "plugin_timeout"],
    ...read,
    callers: ["client"],
  }),
  "plugin/restart": defineOp({ description: "Stops a plugin and starts it again.", params: z.object({ plugin: Ref, account: Id.optional() }), result: PluginResult, ...write }),
  "plugin/sign_out": defineOp({
    description: "Forgets a plugin's credentials.",
    params: z.object({ plugin: Ref, account: Id.optional(), delete_data: z.boolean().optional() }),
    result: PluginResult,
    ...app,
  }),
  "plugin/remove": defineOp({
    description: "Removes a plugin with its credentials, settings and events.",
    params: z.object({ plugin: Ref, delete_data: z.boolean().optional().describe("Its data folder too. By default that stays for the next time a plugin has this short name.") }),
    result: Empty,
    ...app,
  }),
  "plugin/login_start": defineOp({
    description: "Starts signing in; the steps come with the plugin (`Plugin.login`). A sign-in already under way starts over.",
    params: z.object({ plugin: Ref, account: Id.optional(), add: z.boolean().optional() }),
    result: PluginResult,
    errors: ["plugin_not_running"],
    ...app,
  }),
  "plugin/login_answer": defineOp({
    description: "Answers the current step of a sign-in.",
    params: z.object({ plugin: Ref, login: Id, turn: z.int().min(1), values: z.record(z.string(), z.string()) }),
    result: Empty,
    errors: ["expired"],
    ...app,
  }),
  "plugin/login_cancel": defineOp({ description: "Gives up a sign-in.", params: z.object({ plugin: Ref, login: Id }), result: Empty, ...app }),
  "plugin/recent": defineOp({
    description: "The latest events, read from the service and not kept: shown after signing in, to see that it works.",
    params: z.object({ plugin: Ref, account: Id.optional() }),
    result: z.object({ events: z.array(PluginEventSchema) }),
    errors: ["plugin_not_running", "plugin_timeout"],
    ...read,
    callers: ["client"],
  }),
  "plugin/events": defineOp({
    description: "The events a plugin received, newest first.",
    params: z.object({
      plugin: Ref,
      account: Id.optional(),
      type: z.string().min(1).optional(),
      entry: Id.optional(),
      through: Id.optional().describe("Include only events through this card snapshot, before paging."),
      event: Id.optional(),
      source: z.string().min(1).optional(),
      key: z.string().min(1).optional(),
      with_sources: z.boolean().optional(),
      ...pageParams,
    }),
    result: watchedPage(PluginEventSchema).extend({
      total: z.int().nonnegative().optional().describe("Matching events before pagination."),
      sources: z.array(PluginAccountSchema).optional().describe("Latest names by source id for this type."),
      destinations: destinations.optional().describe("Available choices and last usable destination for a single event."),
      entry_count: z.int().nonnegative().optional().describe("For a single Inbox event, the group size through this event."),
      delivery_id: Id.optional().describe("Last completed manual input for this event. Pass it as again for another hand-off."),
      previous: Id.optional().describe("For a single event, the last session used for this source and key."),
    }),
    ...read,
    paged: true,
    topic: "plugin_events",
  }),
  "plugin/inbox": defineOp({
    description: "Set the Inbox rule for one event type on an installed plugin.",
    params: z.strictObject({ request_id: RequestId, plugin: Ref, account: Id.optional(), type: Id, enabled: z.boolean(), sources: z.array(Id).optional() }),
    result: PluginResult,
    ...write,
    callers: ["cli"],
  }),
  "plugin/forward": defineOp({
    description: "Attach stored events to an agent message without handling any Inbox entry.",
    params: z.strictObject({
      request_id: RequestId,
      events: z.array(z.object({ plugin: Ref, id: Id })).min(1),
      files: FirstInputSchema.shape.parts.optional(),
      report: z.boolean().optional(),
      report_wait: z.boolean().optional(),
      text: z.string().optional(),
      target: destination,
    }),
    result: z.object({ session: Id, input_id: Id, report: z.boolean().optional() }),
    ...write,
    callers: ["cli"],
  }),
  "plugin/send_test": defineOp({
    description: "Adds one event of a type, marked as a test.",
    params: z.object({ request_id: RequestId.optional(), plugin: Ref, account: Id.optional(), type: z.string().min(1) }),
    result: z.object({ event: PluginEventSchema }),
    ...write,
  }),
  "plugin/tools": defineOp({
    description: "The tools agents can call now. `revision` changes whenever they do.",
    params: z.object({}),
    result: z.object({ revision: z.string(), tools: z.array(PluginToolEntrySchema) }),
    ...read,
    callers: ["cli"],
  }),
  "plugin/deliver": defineOp({
    description: "Send stored plugin events to a session or the current lead of a topic, optionally starting one.",
    params: z
      .strictObject({
        request_id: RequestId,
        events: z.array(Id).min(1).optional(),
        text: z.string().optional(),
        target: destination,
        entry: Id.optional(),
        version: Version.optional(),
        through: Id.optional().describe("Send the entry through this event without enumerating members or supplying a version."),
        again: Id.optional().describe("The previous input_id the person saw. Reuse that selection or supply a subset in events."),
      })
      .refine(({ entry, version, through, events, again }) => {
        if (through) return !!entry && !version && !events && !again;
        if (again) return !entry && !version;
        return !!events && (entry === undefined) === (version === undefined);
      }),
    result: z.object({ session: Id, input_id: Id }),
    errors: ["not_resumable", "location_required", "service_removed", "already_live", ...TOPIC_OPS["topic/start"].errors],
    ...app,
  }),
  "plugin/approval": defineOp({
    description: "The complete plain text of one outstanding tool request.",
    params: z.object({ approval: Id }),
    result: PluginApprovalResultSchema,
    errors: ["expired"],
    ...read,
    callers: ["client"],
  }),
  "plugin/answer": defineOp({
    description: "Decides once on the arguments already stored by the hub.",
    params: z.strictObject({ approval: Id, allow: z.boolean(), reason: z.string().max(2000).optional(), choices: JsonObjectSchema.refine((v) => cardSelections.safeParse(v).success).optional() }),
    result: Empty,
    errors: ["expired", "invalid_arguments"],
    ...app,
  }),
  "plugin/call_tool": defineOp({
    description: "Calls a plugin's tool.",
    params: z.object({
      request_id: RequestId,
      plugin: Ref,
      account: Id.optional(),
      tool: z.string().min(1),
      arguments: JsonObjectSchema,
      transfer: Id.optional().describe("Single-use upload batch staged by the authenticated node for this call."),
    }),
    result: PluginToolResultSchema,
    errors: ["plugin_not_running", "plugin_timeout", "invalid_arguments"],
    ...write,
    secret_result: true,
  }),
  "plugin/logs": defineOp({
    description: "What a plugin wrote since the hub started, oldest first: the last 500 lines.",
    params: z.object({ plugin: Ref, account: Id.optional() }),
    result: z.object({ lines: z.array(z.object({ at: z.string(), text: z.string(), account: z.string().optional() })) }),
    ...read,
  }),
} as const;
