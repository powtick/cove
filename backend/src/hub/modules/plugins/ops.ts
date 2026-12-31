import type { JsonObject } from "@agent-bridge/protocol";
// The `plugin/*` operations (docs/architecture/plugins.md §5).
import type * as z from "zod";
import { type CoveActor, eventOf, type OpParams, type OpResult, type PluginEvent, PluginEventInputSchema, type PluginTool } from "../../../ops/index.js";
import type { PLUGIN_OPS } from "../../../ops/plugin.js";
import { badSetting, PluginSettingsSchema } from "../../../ops/types/plugin-settings.js";
import { SQL_STATE, sqlStateOf } from "../../../platform/db.js";
import { PAGE_DEFAULT_LIMIT, PLUGIN_TOOL_TIMEOUT_MS } from "../../../shared/constants.js";
import { eventPage } from "../../db/repos/plugin-events.js";
import { inboxRules } from "../../db/repos/plugin-inbox.js";
import { findPlugin, type LibraryRow, listLibraries, listPlugins, type PluginRow } from "../../db/repos/plugins.js";
import { eventTasks } from "../../db/repos/tasks.js";
import { type Handled, type HandlerDeps, jsonObject } from "../../handlers/context.js";
import { type Outcome, ok, refuse } from "../../outcome.js";
import { openPackage, pick, type Unpacked } from "./libraries.js";
import type { PluginModule } from "./module.js";
import { argumentProblem, toolCaller, toolResult } from "./tools.js";
import { pluginState } from "./view.js";

export type PluginOpDeps = Pick<HandlerDeps, "db" | "clock" | "newId" | "cursor" | "hub"> & { readonly module: PluginModule };
type Reply<N extends keyof typeof PLUGIN_OPS> = Promise<Outcome<Handled<OpResult<N>>>>;

function page<T extends { readonly id: string }>(rows: readonly T[], limit: number): { items: T[]; next?: string } {
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return rows.length > limit && last !== undefined ? { items, next: last.id } : { items };
}

function libraryView({ commit: _, ...library }: LibraryRow) {
  return library;
}

async function onPlugin<R>(deps: PluginOpDeps, ref: string, run: (row: PluginRow) => Promise<Outcome<Handled<R>>>): Promise<Outcome<Handled<R>>> {
  const row = await findPlugin(deps.db, ref);
  return row === undefined ? refuse("not_found") : run(row);
}

async function pluginResult(deps: PluginOpDeps, id: string, effects = true): Promise<Outcome<Handled<OpResult<"plugin/restart">>>> {
  const [plugin] = await deps.module.plugins.views([id]);
  return plugin === undefined ? refuse("not_found") : ok({ result: { plugin }, ...(effects && { effects: { plugins: [id] } }) });
}

/** Why a plugin cannot be asked anything now; `undefined` when it can. */
function notRunning(deps: PluginOpDeps, row: PluginRow): ReturnType<typeof refuse> | undefined {
  const state = pluginState(row, deps.module.plugins.live(row.id));
  return state === "running" ? undefined : refuse("plugin_not_running", { reason: state });
}

export async function pluginList(deps: PluginOpDeps, p: OpParams<"plugin/list">): Reply<"plugin/list"> {
  const limit = p.limit ?? PAGE_DEFAULT_LIMIT;
  const cursor = deps.cursor("plugins");
  const { items, next } = page(await listPlugins(deps.db, p.after, limit + 1), limit);
  return ok({ result: { items: await deps.module.plugins.viewsOf(items), ...(next !== undefined && { next }), cursor } });
}

export function pluginGet(deps: PluginOpDeps, p: OpParams<"plugin/get">): Reply<"plugin/get"> {
  return onPlugin(deps, p.plugin, async (row) => {
    const [plugin] = await deps.module.plugins.viewsOf([row]);
    if (plugin === undefined) return refuse("not_found");
    const automations = (await eventTasks(deps.db, row.id)).map((t) => ({ id: t.id, name: t.name, types: eventOf(t.triggers)?.types ?? [] }));
    return ok({ result: { plugin, automations, manifest: row.manifest, settings: row.settings, inbox: await inboxRules(deps.db, row.id), has_data: await deps.module.files.hasData(row.key) } });
  });
}

export async function pluginIcon(deps: PluginOpDeps, p: OpParams<"plugin/icon">): Reply<"plugin/icon"> {
  const png = await deps.module.files.icon(p.icon);
  return png === undefined ? refuse("not_found") : ok({ result: { png: Buffer.from(png).toString("base64") } });
}

// -------------------------------------------------------------------- libraries and installing

export async function pluginLibraryList(deps: PluginOpDeps, p: OpParams<"plugin/library_list">): Reply<"plugin/library_list"> {
  const limit = p.limit ?? PAGE_DEFAULT_LIMIT;
  const { items, next } = page(await listLibraries(deps.db, p.after, limit + 1), limit);
  return ok({ result: { items: items.map(libraryView), ...(next !== undefined && { next }) } });
}

/** What a library's installed plugins show may change with it: their update. */
async function libraryResult(deps: PluginOpDeps, read: Outcome<LibraryRow>): Reply<"plugin/library_add"> {
  if (!read.ok) return read;
  const plugins = await deps.module.plugins.fromLibrary(read.value.id);
  return ok({ result: { library: libraryView(read.value) }, effects: { plugins } });
}

export async function pluginLibraryAdd(deps: PluginOpDeps, p: OpParams<"plugin/library_add">): Reply<"plugin/library_add"> {
  return libraryResult(deps, await deps.module.libraries.add(p.url));
}

export async function pluginLibraryRefresh(deps: PluginOpDeps, p: OpParams<"plugin/library_refresh">): Reply<"plugin/library_refresh"> {
  return libraryResult(deps, await deps.module.libraries.refresh(p.library));
}

export async function pluginLibraryRemove(deps: PluginOpDeps, p: OpParams<"plugin/library_remove">): Reply<"plugin/library_remove"> {
  const plugins = await deps.module.plugins.fromLibrary(p.library);
  return (await deps.module.libraries.remove(p.library)) ? ok({ result: {}, effects: { plugins } }) : refuse("not_found");
}

async function uploaded(deps: PluginOpDeps, ref: string) {
  const bytes = await deps.module.upload(ref);
  return bytes.ok ? openPackage(bytes.value, deps.hub.version) : bytes;
}

export async function pluginPreview(deps: PluginOpDeps, p: OpParams<"plugin/preview">): Reply<"plugin/preview"> {
  const opened = await uploaded(deps, p.package);
  if (!opened.ok) return opened;
  const { offers, skipped, icons } = opened.value.content;
  const [first] = skipped;
  if (offers.length === 0) return refuse("plugin_invalid", first === undefined ? { field: "plugins", reason: "missing" } : { field: first.path, reason: first.reason });
  await deps.module.files.saveIcons(icons);
  return ok({ result: { package: p.package, offers: [...offers] } });
}

type Source = NonNullable<OpParams<"plugin/upgrade">["source"]>;

async function unpack(deps: PluginOpDeps, source: Source): Promise<Outcome<Unpacked>> {
  if (source.from === "library") return deps.module.libraries.unpack(source.library, source.path);
  const opened = await uploaded(deps, source.package);
  if (!opened.ok) return opened;
  await deps.module.files.saveIcons(opened.value.content.icons);
  return pick(opened.value, source.path);
}

function libraryOf(source: Source): PluginRow["library"] {
  return source.from === "library" ? { id: source.library, path: source.path } : null;
}

export async function pluginInstall(deps: PluginOpDeps, p: OpParams<"plugin/install">): Reply<"plugin/install"> {
  const from = await unpack(deps, p.source);
  if (!from.ok) return from;
  try {
    const installed = await deps.module.plugins.install(from.value, p.key ?? from.value.offer.manifest.id, libraryOf(p.source));
    return installed.ok ? pluginResult(deps, installed.value) : installed;
  } catch (error) {
    if (sqlStateOf(error) === SQL_STATE.uniqueViolation) return refuse("name_taken");
    throw error;
  }
}

export function pluginUpgrade(deps: PluginOpDeps, p: OpParams<"plugin/upgrade">): Reply<"plugin/upgrade"> {
  return onPlugin(deps, p.plugin, async (row) => {
    const source: Source | undefined = p.source ?? (row.library === null ? undefined : { from: "library", library: row.library.id, path: row.library.path });
    if (source === undefined) return refuse("invalid_params");
    const from = await unpack(deps, source);
    if (!from.ok) return from;
    const upgraded = await deps.module.plugins.upgrade(row, from.value, libraryOf(source));
    return upgraded.ok ? pluginResult(deps, row.id) : upgraded;
  });
}

// -------------------------------------------------------------------- one plugin

export function pluginUpdate(deps: PluginOpDeps, p: OpParams<"plugin/update">): Reply<"plugin/update"> {
  if (p.inbox && (p.settings !== undefined || p.enabled !== undefined)) return Promise.resolve(refuse("invalid_settings", { field: "inbox" }));
  return onPlugin(deps, p.plugin, async (row) => {
    const settings = p.settings === undefined ? undefined : PluginSettingsSchema.safeParse(p.settings);
    const bad = settings && (settings.success ? badSetting(row.manifest, settings.data) : String(settings.error.issues[0]?.path[0]));
    if (bad !== undefined) return refuse("invalid_settings", { field: bad });
    const done = p.inbox
      ? await deps.module.plugins.events.configure(row.id, p.inbox, p.version)
      : await deps.module.plugins.apply(row.id, { ...(settings?.success && { settings: settings.data }), ...(p.enabled !== undefined && { enabled: p.enabled }) }, p.version);
    if (done === "invalid") return refuse("invalid_settings", { field: "inbox.type" });
    if (done === "gone") return refuse("not_found");
    const result = await pluginResult(deps, row.id);
    return done === "stale" && result.ok ? refuse("conflict", { current: jsonObject(result.value.result.plugin) }) : result;
  });
}

export function pluginConfigOptions(deps: PluginOpDeps, p: OpParams<"plugin/config_options">): Reply<"plugin/config_options"> {
  return onPlugin(deps, p.plugin, async (row) => {
    const field = row.manifest.config.find((one) => one.key === p.key);
    if (field === undefined) return refuse("not_found");
    if (field.options !== undefined) return ok({ result: { options: field.options } });
    return deps.module.plugins.options(row.id, p.key);
  });
}

export function pluginRestart(deps: PluginOpDeps, p: OpParams<"plugin/restart">): Reply<"plugin/restart"> {
  return onPlugin(deps, p.plugin, async (row) => {
    await deps.module.plugins.restart(row.id);
    return pluginResult(deps, row.id);
  });
}

export function pluginSignOut(deps: PluginOpDeps, p: OpParams<"plugin/sign_out">): Reply<"plugin/sign_out"> {
  return onPlugin(deps, p.plugin, async (row) => {
    await deps.module.plugins.apply(row.id, { account: null, sealed: null, login_expired: false, cursor: null });
    return pluginResult(deps, row.id);
  });
}

export function pluginRemove(deps: PluginOpDeps, p: OpParams<"plugin/remove">): Reply<"plugin/remove"> {
  return onPlugin(deps, p.plugin, async (row) => {
    await deps.module.plugins.remove(row, p.delete_data === true);
    await deps.module.approvals?.closed();
    return ok({ result: {}, effects: { plugins: [row.id] } });
  });
}

export function pluginLoginStart(deps: PluginOpDeps, p: OpParams<"plugin/login_start">): Reply<"plugin/login_start"> {
  return onPlugin(deps, p.plugin, async (row) => {
    if (deps.module.plugins.live(row.id)?.phase !== "ready") return refuse("plugin_not_running", { reason: pluginState(row, deps.module.plugins.live(row.id)) });
    await deps.module.plugins.logins.start(row.id);
    return pluginResult(deps, row.id, false);
  });
}

export function pluginLoginAnswer(deps: PluginOpDeps, p: OpParams<"plugin/login_answer">): Reply<"plugin/login_answer"> {
  return onPlugin(deps, p.plugin, async (row) => {
    const taken = deps.module.plugins.logins.answer(row.id, p.login, p.turn, p.values);
    if (!taken.ok) return taken;
    await taken.value;
    return ok({ result: {} });
  });
}

export function pluginLoginCancel(deps: PluginOpDeps, p: OpParams<"plugin/login_cancel">): Reply<"plugin/login_cancel"> {
  return onPlugin(deps, p.plugin, async (row) => {
    deps.module.plugins.logins.cancel(row.id, p.login);
    return ok({ result: {} });
  });
}

// -------------------------------------------------------------------- events, tools, logs

export function pluginRecent(deps: PluginOpDeps, p: OpParams<"plugin/recent">): Reply<"plugin/recent"> {
  return onPlugin(deps, p.plugin, async (row) => notRunning(deps, row) ?? deps.module.plugins.recent(row.id));
}

export function pluginEvents(deps: PluginOpDeps, p: OpParams<"plugin/events">, topics = true): Reply<"plugin/events"> {
  return onPlugin(deps, p.plugin, async (row) => {
    const limit = p.limit ?? PAGE_DEFAULT_LIMIT;
    const cursor = deps.cursor("plugin_events", row.id);
    const { items, ...info } = await eventPage(deps.db, row.id, { ...p, limit: limit + 1 }, topics);
    return ok({ result: { ...page(items, limit), ...info, cursor } });
  });
}

export function pluginSendTest(deps: PluginOpDeps, p: OpParams<"plugin/send_test">): Reply<"plugin/send_test"> {
  return onPlugin(deps, p.plugin, async (row) => {
    const type = row.manifest.events.find((one) => one.type === p.type);
    if (type === undefined) return refuse("not_found");
    const { cursor: _, ...sample } = type.sample ?? {};
    const event = PluginEventInputSchema.safeParse({ title: type.name, ...sample, id: `test:${deps.newId()}`, type: type.type, at: deps.clock.now().toISOString() });
    if (!event.success) return refuse("plugin_invalid", { field: `events.${type.type}.sample`, reason: event.error.issues[0]?.message ?? "invalid" });
    const kept: PluginEvent | null | undefined = await deps.module.plugins.keep(row.id, event.data, true);
    return kept ? ok({ result: { event: kept } }) : refuse("not_found");
  });
}

export async function pluginTools(deps: PluginOpDeps): Reply<"plugin/tools"> {
  return ok({ result: await deps.module.plugins.tools() });
}

export function pluginCallTool(deps: PluginOpDeps, p: z.output<(typeof PLUGIN_OPS)["plugin/call_tool"]["params"]>, actor: CoveActor, device?: string): Reply<"plugin/call_tool"> {
  return onPlugin(deps, p.plugin, async (row) => {
    const tool = row.manifest.tools.find((one) => one.name === p.tool);
    if (tool === undefined) return refuse("not_found");
    const stopped = notRunning(deps, row);
    if (stopped !== undefined) return stopped;
    const problem = argumentProblem(tool, p.arguments);
    if (problem !== undefined) return refuse("invalid_arguments", { reason: problem });
    return invoke(deps, row, tool, p, { actor, device });
  });
}

async function invoke(
  deps: PluginOpDeps,
  row: PluginRow,
  tool: PluginTool,
  p: z.output<(typeof PLUGIN_OPS)["plugin/call_tool"]["params"]>,
  { actor, device }: { actor: CoveActor; device: string | undefined },
): Reply<"plugin/call_tool"> {
  const { inputs, approvals, plugins } = deps.module;
  const files = p.transfer ? inputs.take(device, p.transfer) : [];
  if (!files) return refuse("invalid_arguments", { reason: "Upload the files again from the calling device." });
  let kept = false;
  try {
    let args: JsonObject;
    try {
      args = inputs.arguments(tool, p.arguments, files);
      await inputs.verify(files);
    } catch (error) {
      return refuse("invalid_arguments", { reason: error instanceof Error ? error.message : "Check the files." });
    }
    const caller = await toolCaller(deps.db, actor);
    if (tool.confirm) {
      if (actor.kind === "device" && actor.client) caller.approved = true;
      else {
        if (!approvals) return refuse("module_disabled", { module: "inbox" });
        const batch = files.length
          ? {
              files,
              arguments: args,
              keep: () => {
                kept = true;
              },
            }
          : undefined;
        return ok({ result: await approvals.ask(row, tool, p.arguments, caller, batch) });
      }
    }
    const result = toolResult(await plugins.call(row.id, "tools/call", { name: tool.name, arguments: args, caller }, PLUGIN_TOOL_TIMEOUT_MS));
    return result.ok ? ok({ result: result.value }) : result;
  } finally {
    if (!kept) await inputs.remove(files);
  }
}
export function pluginLogs(deps: PluginOpDeps, p: OpParams<"plugin/logs">): Reply<"plugin/logs"> {
  return onPlugin(deps, p.plugin, async (row) => ok({ result: { lines: [...deps.module.plugins.logs(row.id)] } }));
}
