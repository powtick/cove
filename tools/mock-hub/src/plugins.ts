// Plugins of the development hub: nothing runs, but every state, step and refusal a client draws can be reached.
// Signing in takes any value; `wrong` is refused, to see the step come back with its error.
import { readFileSync } from "node:fs";
import type { JsonObject } from "@agent-bridge/protocol";
import {
  type OpName,
  type OpParams,
  type OpResult,
  type Plugin,
  type PluginEvent,
  type PluginInboxRule,
  type PluginLibrary,
  type PluginLoginStep,
  type PluginManifest,
  PluginManifestSchema,
  type PluginOffer,
  type PluginSettings,
  type PluginState,
  TERMINAL_AGENT,
} from "@cove/backend/ops";

import { badSetting, PluginSettingsSchema } from "../../../backend/src/ops/types/plugin-settings.js";
import { compareSemver, isoAt, MockError, paginate, toJson } from "./protocol.js";
import { type HubListeners, type MockState, nextId, nowIso } from "./state.js";

const HOUR = 3_600_000;
const NOTES = new URL("../../plugin-library/plugins/notes/", import.meta.url);
export const NOTES_ICON = "notes-icon";

interface MockPlugin {
  readonly id: string;
  readonly key: string;
  readonly created_at: string;
  manifest: PluginManifest;
  library?: { readonly id: string; readonly path: string };
  icon?: string;
  account?: { id: string; name: string };
  state: PluginState;
  problem?: string;
  settings: PluginSettings;
  login?: Plugin["login"];
  events: PluginEvent[];
  eventTopics?: Map<string, string>;
  deliveries?: Map<string, string>;
  inbox?: PluginInboxRule[];
  /** When the last event came, for a sign-in that expired. */
  readonly silent_since?: string;
  version: number;
}

export interface MockPlugins {
  readonly installed: Map<string, MockPlugin>;
  receipts?: Map<string, string[]>;
  readonly pictures?: ReadonlyMap<string, string>;
  readonly repositories?: ReadonlyMap<string, Pick<PluginLibrary, "name" | "single" | "offers">>;
  readonly packages?: ReadonlyMap<string, PluginOffer[]>;
  readonly libraries: Map<string, PluginLibrary>;
}

const schema = (properties: JsonObject, required: string[] = []): JsonObject => ({ type: "object", properties, required });
const text = (description: string): JsonObject => ({ type: "string", description });

function manifest(value: object): PluginManifest {
  return PluginManifestSchema.parse({ schema: 1, version: "1.0.0", server: ["bun", "src/server.ts"], ...value });
}

const GITHUB = manifest({
  id: "github",
  name: "GitHub",
  description: "Receives CI results, reviews and issues, searches code and comments",
  version: "1.4.2",
  hosts: ["api.github.com"],
  login: true,
  config: [
    { key: "repositories", label: "Repositories", type: "list" },
    {
      key: "interval",
      label: "Check every",
      type: "select",
      options: [
        { value: "1", label: "1 minute" },
        { value: "5", label: "5 minutes" },
      ],
    },
    { key: "ignore_bots", label: "Ignore bots", type: "switch" },
  ],
  events: [
    { type: "ci_failed", name: "CI failed", source_name: "Repository", actor: "none" },
    { type: "review_requested", name: "Review requested", source_name: "Repository", key_name: "Pull request", actor: "person" },
    { type: "mentioned", name: "Mentioned", source_name: "Repository", actor: "person" },
  ],
  tools: [
    { name: "search", title: "Search code, issues and pull requests", description: "Searches GitHub.", access: "read", input_schema: schema({ query: text("What to look for") }, ["query"]) },
    {
      name: "comment",
      title: "Comment",
      description: "Comments on an issue or pull request.",
      access: "write",
      input_schema: schema({ number: text("Its number"), body: text("Markdown") }, ["number", "body"]),
    },
  ],
});
const LINEAR = manifest({
  id: "linear",
  name: "Linear",
  description: "Receives issues assigned to you and changes their status",
  hosts: ["api.linear.app"],
  login: true,
  events: [{ type: "assigned", name: "Assigned to me", source_name: "Team", actor: "person" }],
  tools: [{ name: "update", title: "Change an issue", description: "Changes an issue's status.", access: "write", input_schema: schema({ issue: text("Its id") }, ["issue"]) }],
});
const SENTRY = manifest({
  id: "sentry",
  name: "Sentry",
  description: "Receives new errors and reads their details",
  version: "0.3.1",
  hosts: ["sentry.io"],
  login: true,
  events: [{ type: "new_error", name: "New error", source_name: "Project", actor: "none" }],
  tools: [{ name: "read", title: "Read an error", description: "Reads an error's details.", access: "read", input_schema: schema({ id: text("Its id") }, ["id"]) }],
});
const RSS = manifest({
  id: "rss",
  name: "RSS",
  description: "Follows sites and blogs",
  config: [{ key: "feeds", label: "Feeds", type: "list", required: true }],
  events: [{ type: "article", name: "New article", source_name: "Site", actor: "none" }],
});
const NOTES_MANIFEST = PluginManifestSchema.parse(JSON.parse(readFileSync(new URL("cove-plugin.json", NOTES), "utf8")));

function offers(): PluginOffer[] {
  return [
    { path: "plugins/github", manifest: GITHUB },
    { path: "plugins/linear", manifest: LINEAR },
    { path: "plugins/notes", manifest: NOTES_MANIFEST, icon: NOTES_ICON },
    { path: "plugins/rss", manifest: RSS },
    { path: "plugins/sentry", manifest: { ...SENTRY, version: "0.4.0" } },
  ];
}

export function seedPlugins(now: number): MockPlugins {
  const id = (n: number) => `0190a8f0-0000-7000-8000-0000000007${String(n).padStart(2, "0")}`;
  const library: PluginLibrary = { id: id(1), url: "https://github.com/harbor/plugins", name: "Harbor plugins", single: false, offers: offers(), skipped: [], checked_at: isoAt(now - HOUR) };
  const from = (path: string) => ({ id: library.id, path });
  const created_at = isoAt(now - 200 * HOUR);
  const reviews = [
    "#412 Replace the expired signature check",
    "#409 Fix garbled exports",
    "#401 New sign-in page",
    "#398 Update the packager",
    "#390 Remove the old settings",
    "#386 Split logs by day",
  ];
  const github = id(2);
  const event = (n: number, type: string, title: string, hours: number): PluginEvent => ({
    id: `0190a8f0-0000-7000-8000-00000008${String(99 - n).padStart(4, "0")}`,
    plugin: github,
    type,
    at: isoAt(now - hours * HOUR),
    received_at: isoAt(now - hours * HOUR),
    source: n % 2 === 0 ? { id: "harbor/lantern", name: "lantern" } : { id: "harbor/core", name: "harbor" },
    title,
    summary: "+86 −24, 3 files",
    body: "The signing library is no longer maintained. This uses the system's own check.\n\n- Old signatures still pass\n- Expired ones are refused",
    link: { label: "Open pull request", url: "https://github.com/harbor/core/pull/412" },
    actor: { id: "u-7", name: "Mei" },
  });
  const plugins: MockPlugin[] = [
    {
      id: github,
      key: "github",
      created_at,
      manifest: GITHUB,
      library: from("plugins/github"),
      account: { id: "octo", name: "octo-harbor" },
      state: "running",
      settings: { repositories: ["harbor", "lantern"], interval: "1", ignore_bots: true },
      events: [...reviews.map((title, i) => event(i, "review_requested", title, 2 + i * 9)), event(20, "ci_failed", "CI failed on main", 30)],
      version: 1,
    },
    {
      id: id(3),
      key: "linear",
      created_at,
      manifest: LINEAR,
      library: from("plugins/linear"),
      account: { id: "harbor", name: "Harbor" },
      state: "login_expired",
      silent_since: isoAt(now - 50 * HOUR),
      settings: {},
      events: [],
      version: 1,
    },
    {
      id: id(4),
      key: "sentry",
      created_at,
      manifest: SENTRY,
      library: from("plugins/sentry"),
      account: { id: "harbor", name: "harbor" },
      state: "running",
      settings: {},
      events: [],
      version: 1,
    },
  ];
  return { installed: new Map(plugins.map((plugin) => [plugin.id, plugin])), libraries: new Map([[library.id, library]]) };
}

export function pluginView(state: MockState, plugin: MockPlugin): Plugin {
  const { manifest: m } = plugin;
  const offer = plugin.library && state.plugins.libraries.get(plugin.library.id)?.offers.find((one) => one.path === plugin.library?.path);
  return {
    id: plugin.id,
    kind: m.id,
    key: plugin.key,
    name: m.name,
    description: m.description,
    ...(plugin.icon && { icon: plugin.icon }),
    installed_version: m.version,
    ...(offer && compareSemver(offer.manifest.version, m.version) > 0 && { update: offer.manifest.version }),
    ...(plugin.library && state.plugins.libraries.has(plugin.library.id) && { library: plugin.library.id }),
    ...(plugin.account && { account: plugin.account }),
    state: plugin.state,
    ...(plugin.problem && { problem: plugin.problem }),
    ...(plugin.login && { login: plugin.login }),
    ...(plugin.state === "login_expired" && plugin.silent_since && { last_event_at: plugin.silent_since }),
    tools: m.tools.map(({ name, title }) => ({ name, title })),
    has_login: m.login,
    has_settings: m.config.length > 0,
    created_at: plugin.created_at,
    version: plugin.version,
  };
}

/** What a plugin is once nothing is in its way any more. */
function settled(plugin: MockPlugin): PluginState {
  if (plugin.manifest.login && !plugin.account) return "needs_login";
  const isSet = (value: PluginSettings[string] | undefined) => typeof value === "boolean" || (value?.length ?? 0) > 0;
  return plugin.manifest.config.every((field) => !field.required || isSet(plugin.settings[field.key])) ? "running" : "needs_settings";
}

const FORM: PluginLoginStep = {
  kind: "form",
  fields: [
    { key: "name", label: "Account", required: true },
    { key: "token", label: "Access token", type: "password", required: true },
  ],
};

export function mockPluginOps(state: MockState, listeners: HubListeners, op: OpName, raw: Record<string, unknown>): unknown {
  const { installed, libraries } = state.plugins;
  const changed = (plugin: MockPlugin) => {
    listeners.onTopicChange("plugins", undefined, state.topicLog.append({ upserts: [pluginView(state, plugin)] }, "plugins"));
    return { plugin: pluginView(state, plugin) };
  };
  const find = (ref: unknown): MockPlugin => {
    const plugin = [...installed.values()].find((one) => one.id === ref || one.key === ref);
    if (!plugin) throw new MockError("not_found", "plugin not found");
    return plugin;
  };
  const library = (id: string): PluginLibrary => {
    const found = libraries.get(id);
    if (!found) throw new MockError("not_found", "library not found");
    return found;
  };
  const packaged = (ref: unknown) => (typeof ref === "string" ? (state.plugins.packages?.get(ref) ?? offers()) : offers());
  const offerOf = (source: NonNullable<OpParams<"plugin/upgrade">["source"]>) => {
    const offer = (source.from === "library" ? library(source.library).offers : packaged(source.package)).find((one) => one.path === source.path);
    if (!offer) throw new MockError("not_found", "plugin not found");
    return { offer, ...(source.from === "library" && { library: { id: source.library, path: source.path } }) };
  };
  const working = (plugin: MockPlugin) => {
    if (plugin.state !== "running") throw new MockError("plugin_not_running", "the plugin cannot answer now", { reason: plugin.state });
  };
  const received = (plugin: MockPlugin, event: PluginEvent) => {
    plugin.events.unshift(event);
    listeners.onTopicChange("plugin_events", plugin.id, state.topicLog.append({ upserts: [event] }, "plugin_events", plugin.id));
  };

  switch (op) {
    case "plugin/list": {
      const p = raw as OpParams<typeof op>;
      return {
        ...paginate(
          [...installed.values()].map((plugin) => pluginView(state, plugin)),
          p.after,
          p.limit,
        ),
        cursor: state.topicLog.cursor("plugins"),
      };
    }
    case "plugin/get": {
      const plugin = find(raw.plugin);
      return { plugin: pluginView(state, plugin), manifest: plugin.manifest, settings: plugin.settings, inbox: plugin.inbox ?? [] };
    }
    case "plugin/icon":
      if (typeof raw.icon === "string" && state.plugins.pictures?.has(raw.icon)) return { png: state.plugins.pictures.get(raw.icon) };
      if (raw.icon !== NOTES_ICON) throw new MockError("not_found", "icon not found");
      return { png: readFileSync(new URL("icon.png", NOTES)).toString("base64") };
    case "plugin/library_list": {
      const p = raw as OpParams<typeof op>;
      return paginate([...libraries.values()], p.after, p.limit);
    }
    case "plugin/library_add": {
      const { url: given } = raw as OpParams<typeof op>;
      const url = `https://${given.replace(/^https:\/\//, "").replace(/(\.git)?\/*$/, "")}`;
      if (url.split("/").length < 5) throw new MockError("library_unreachable", "not a repository address", { reason: "bad_address" });
      if (url.includes("missing")) throw new MockError("library_unreachable", "repository not found", { reason: "not_found" });
      if (url.includes("empty")) throw new MockError("plugin_invalid", "no plugin in it", { field: "cove-plugin.json", reason: "missing" });
      const known = [...libraries.values()].find((one) => one.url === url);
      const single = url.includes("single");
      const added: PluginLibrary = known ?? {
        id: nextId(state),
        url,
        name: single ? RSS.name : (url.split("/").at(-1) ?? url),
        single,
        offers: single ? [{ path: "", manifest: RSS }] : offers().slice(1, 4),
        ...state.plugins.repositories?.get(url),
        skipped: [],
        checked_at: nowIso(state),
      };
      libraries.set(added.id, added);
      return { library: added };
    }
    case "plugin/library_refresh": {
      const found = library(String(raw.library));
      found.checked_at = nowIso(state);
      return { library: found };
    }
    case "plugin/library_remove": {
      library(String(raw.library));
      libraries.delete(String(raw.library));
      for (const plugin of installed.values()) if (plugin.library?.id === raw.library) changed(plugin);
      return {};
    }
    case "plugin/preview":
      return { package: raw.package, offers: packaged(raw.package) };
    case "plugin/install": {
      const p = raw as OpParams<typeof op>;
      const from = offerOf(p.source);
      const key = p.key ?? from.offer.manifest.id;
      if ([...installed.values()].some((one) => one.key === key)) throw new MockError("name_taken", "short name in use");
      const plugin: MockPlugin = {
        id: nextId(state),
        key,
        created_at: nowIso(state),
        manifest: from.offer.manifest,
        ...(from.library && { library: from.library }),
        ...(from.offer.icon && { icon: from.offer.icon }),
        state: "starting",
        settings: {},
        events: [],
        version: 1,
      };
      plugin.state = settled(plugin);
      installed.set(plugin.id, plugin);
      return changed(plugin);
    }
    case "plugin/upgrade": {
      const p = raw as OpParams<typeof op>;
      const plugin = find(p.plugin);
      const source = p.source ?? (plugin.library && ({ from: "library", library: plugin.library.id, path: plugin.library.path } as const));
      if (!source) throw new MockError("invalid_params", "it has no library");
      plugin.manifest = offerOf(source).offer.manifest;
      plugin.version++;
      return changed(plugin);
    }
    case "plugin/update": {
      const p = raw as OpParams<typeof op>;
      const plugin = find(p.plugin);
      if (plugin.version !== p.version) throw new MockError("conflict", "the plugin changed", { current: toJson(pluginView(state, plugin)) });
      if (p.inbox) {
        const { enabled, ...rule } = p.inbox;
        if (p.settings || p.enabled !== undefined || !plugin.manifest.events.some((e) => e.type === rule.type)) throw new MockError("invalid_settings", "Invalid inbox rule", { field: "inbox" });
        plugin.inbox = (plugin.inbox ?? []).filter((r) => r.type !== rule.type);
        if (enabled) plugin.inbox.push(rule);
      }
      if (p.settings) {
        const settings = PluginSettingsSchema.safeParse(p.settings);
        if (!settings.success) throw new MockError("invalid_settings", "Invalid setting", { field: String(settings.error.issues[0]?.path[0]) });
        const field = badSetting(plugin.manifest, settings.data);
        if (field) throw new MockError("invalid_settings", "Invalid setting", { field });
        plugin.settings = settings.data;
      }
      const enabled = p.enabled ?? plugin.state !== "disabled";
      plugin.state = enabled ? settled(plugin) : "disabled";
      plugin.version++;
      return changed(plugin);
    }
    case "plugin/config_options": {
      const plugin = find(raw.plugin);
      const field = plugin.manifest.config.find((one) => one.key === raw.key);
      if (!field) throw new MockError("not_found", "setting not found");
      return { options: field.options ?? (plugin.manifest.id === "github" ? ["harbor", "lantern", "tidepool"].map((value) => ({ value, label: value })) : []) };
    }
    case "plugin/restart":
      return changed(find(raw.plugin));
    case "plugin/sign_out": {
      const plugin = find(raw.plugin);
      delete plugin.account;
      delete plugin.login;
      plugin.state = settled(plugin);
      plugin.version++;
      return changed(plugin);
    }
    case "plugin/remove": {
      const plugin = find(raw.plugin);
      installed.delete(plugin.id);
      listeners.onTopicChange("plugins", undefined, state.topicLog.append({ removes: [plugin.id] }, "plugins"));
      return {};
    }
    case "plugin/login_start": {
      const plugin = find(raw.plugin);
      plugin.login = { id: nextId(state), turn: 1, step: FORM };
      return changed(plugin);
    }
    case "plugin/login_answer": {
      const p = raw as OpParams<typeof op>;
      const plugin = find(p.plugin);
      const login = plugin.login;
      if (!login || login.id !== p.login || login.turn !== p.turn) throw new MockError("expired", "that step is over");
      if (Object.values(p.values).includes("wrong")) plugin.login = { ...login, turn: login.turn + 1, error: "The service did not accept that." };
      else if (login.step?.kind === "form")
        plugin.login = { id: login.id, turn: login.turn + 1, step: { kind: "page", url: "https://example.com/authorize", code: "HARB-0412", paste: "Code from the page" } };
      else {
        plugin.account ??= { id: "signed-in", name: "harbor" };
        delete plugin.login;
        plugin.state = settled(plugin);
        plugin.version++;
      }
      changed(plugin);
      return {};
    }
    case "plugin/login_cancel": {
      const plugin = find(raw.plugin);
      delete plugin.login;
      changed(plugin);
      return {};
    }
    case "plugin/recent": {
      const plugin = find(raw.plugin);
      working(plugin);
      return { events: plugin.events.slice(0, 3) };
    }
    case "plugin/events": {
      const p = raw as OpParams<typeof op>;
      const plugin = find(p.plugin);
      const ofType = plugin.events.filter((e) => !p.type || e.type === p.type);
      const events = ofType.filter(
        (e) => (!p.through || e.id <= p.through) && (!p.entry || e.entry === p.entry) && (!p.event || e.id === p.event) && (!p.source || e.source?.id === p.source) && (!p.key || e.key === p.key),
      );
      const sources = [...new Map([...ofType].reverse().flatMap((e) => (e.source ? [[e.source.id, e.source] as const] : []))).values()];
      const card = p.event;
      const one = card ? events[0] : undefined;
      const prior = one?.key ? plugin.events.find((e) => e.key === one.key && e.source?.id === one.source?.id && e.session) : undefined;
      const previous = prior?.session;
      const delivery_id = one && plugin.deliveries?.get(one.id);
      return {
        ...paginate(events, p.after, p.limit),
        cursor: state.topicLog.cursor("plugin_events", plugin.id),
        total: events.length,
        ...(p.with_sources && { sources }),
        ...(delivery_id && { delivery_id }),
        ...(one?.entry && { entry_count: plugin.events.filter((e) => e.entry === one.entry && e.id <= one.id).length }),
        ...(card && { destinations: mockDestinations(state, previous, prior && plugin.eventTopics?.get(prior.id)) }),
        ...(previous && { previous }),
      };
    }
    case "plugin/inbox": {
      const p = raw as OpParams<typeof op>;
      const plugin = find(p.plugin);
      if (!plugin.manifest.events.some((e) => e.type === p.type)) throw new MockError("invalid_settings", "No such event type");
      plugin.inbox = (plugin.inbox ?? []).filter((r) => r.type !== p.type);
      if (p.enabled) plugin.inbox.push({ type: p.type, ...(p.sources?.length && { sources: p.sources.map((id) => ({ id, name: id })) }) });
      return { plugin: pluginView(state, plugin) };
    }
    case "plugin/forward": {
      const p = raw as OpParams<typeof op>;
      const session = p.target.kind === "session" ? p.target.session : p.request_id;
      const events = p.events.map((ref) => find(ref.plugin).events.find((event) => event.id === ref.id));
      if (events.some((e) => !e)) throw new MockError("not_found", "No such event");
      for (const event of events) if (event) event.session = session;
      return { session, input_id: "event/" + p.request_id };
    }
    case "plugin/send_test": {
      const plugin = find(raw.plugin);
      const type = plugin.manifest.events.find((one) => one.type === raw.type);
      if (!type) throw new MockError("not_found", "event type not found");
      const event: PluginEvent = { id: nextId(state, "0190a8ff"), plugin: plugin.id, type: type.type, at: nowIso(state), received_at: nowIso(state), title: type.name, test: true };
      received(plugin, event);
      return { event };
    }
    case "plugin/tools": {
      const tools = [...installed.values()]
        .filter((plugin) => plugin.state === "running")
        .flatMap((plugin) =>
          plugin.manifest.tools.map((tool) => ({ ...tool, plugin: plugin.id, plugin_key: plugin.key, plugin_name: plugin.manifest.name, ...(plugin.account && { account: plugin.account.name }) })),
        );
      return { revision: JSON.stringify(tools), tools };
    }
    case "plugin/deliver": {
      return mockDeliver(state, raw as OpParams<typeof op>);
    }
    case "plugin/approval":
    case "plugin/answer":
      if (raw.approval !== "fixture-approval") throw new MockError("expired", "No such approval");
      return op === "plugin/approval" ? { title: "Review message", plugin: "Fixture", verb: "Send", blocks: [{ kind: "text", text: "hi" }] } : {};
    case "plugin/call_tool": {
      const p = raw as OpParams<typeof op>;
      const plugin = find(p.plugin);
      const tool = plugin.manifest.tools.find((one) => one.name === p.tool);
      if (!tool) throw new MockError("not_found", "tool not found");
      working(plugin);
      return { content: [{ type: "text", text: JSON.stringify({ called: tool.name, with: p.arguments }, null, 2) }] };
    }
    case "plugin/logs":
      find(raw.plugin);
      return { lines: ["connected", "3 repositories, checking every minute", "rate limit 4812/5000"].map((line, i) => ({ at: isoAt(state.now() - (3 - i) * 60_000), text: line })) };
    default:
      throw new MockError("internal", `no mock for ${op}`);
  }
}

function mockDestinations(state: MockState, previous?: string, topicId?: string): NonNullable<OpResult<"plugin/events">["destinations"]> {
  const sessions = [...state.sessions.values()].filter((s) => s.session.agent.id !== TERMINAL_AGENT);
  const available = new Map(sessions.map((s) => [s.id, s]));
  const topics = state.modules.includes("topics") ? [...state.topics.values()].filter((t) => available.has(t.main_session)) : [];
  const topic = topics.find((t) => t.id === topicId);
  const session = available.get(topic?.main_session ?? previous ?? "");
  const workspace = session?.session.workspace;
  return {
    has_sessions: !!sessions.length,
    has_topics: !!topics.length,
    previous: !session
      ? null
      : topic
        ? { kind: "topic", id: topic.id, title: topic.name, repo: workspace?.repo?.name ?? workspace?.name, lead: topic.main_session }
        : topicId
          ? null
          : { kind: "session", id: session.id, title: session.session.title || workspace?.name || "", agent: session.session.agent.id, device: state.devices.get(session.device)?.name },
  };
}

function mockDeliver(state: MockState, p: OpParams<"plugin/deliver">) {
  const all = [...state.plugins.installed.values()].flatMap((plugin) => plugin.events.map((event) => ({ plugin, event })));
  const boundary = p.through;
  const group = boundary ? all.filter(({ event }) => event.entry === p.entry && event.id <= boundary).map(({ event }) => event.id) : undefined;
  const selected = p.events ?? (p.again ? state.plugins.receipts?.get(p.again) : group);
  if (!selected?.length || (boundary && !selected.includes(boundary))) throw new MockError("conflict", "Missing snapshot");
  const members = all.filter(({ event }) => selected.includes(event.id));
  if (members.length !== selected.length) throw new MockError("not_found", "No such event");
  for (const { event, plugin } of members) {
    const input = plugin.deliveries?.get(event.id);
    if (input !== p.again) throw new MockError("conflict", "Delivery changed", input && event.session ? { session: event.session, input_id: input } : undefined);
  }
  const topic = p.target.kind === "topic" ? p.target.topic : undefined;
  const session = p.target.kind === "session" ? p.target.session : (topic && state.topics.get(topic)?.main_session) || p.request_id;
  const input_id = "event/" + p.request_id;
  state.plugins.receipts ??= new Map();
  state.plugins.receipts.set(input_id, selected);
  for (const { event, plugin } of members) {
    event.session = session;
    delete event.entry;
    delete event.version;
    plugin.deliveries ??= new Map();
    plugin.deliveries.set(event.id, input_id);
    if (topic) {
      plugin.eventTopics ??= new Map();
      plugin.eventTopics.set(event.id, topic);
    } else plugin.eventTopics?.delete(event.id);
  }
  return { session, input_id };
}
