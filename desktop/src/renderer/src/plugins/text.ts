// Plugins in words: what a plugin's state says, and why something did not work.
import { PLUGIN_TOOL_SERVER, type Plugin } from "@cove/backend/ops";
import { CoveError } from "../data/link";
import type { Translate } from "../shared";

const DAY_MS = 86_400_000;

/** What a person can do about a state: sign in, fill in settings, start it again, turn it on. */
export type Remedy = "login" | "settings" | "restart" | "enable";
export interface Trouble {
  readonly text: string;
  readonly remedy?: Remedy;
  /** Not wrong, only off or unfinished: drawn quietly. */
  readonly quiet?: true;
}

function expired(t: Translate, plugin: Plugin, now: string): string {
  const silent = plugin.last_event_at === undefined ? 0 : Date.parse(now) - Date.parse(plugin.last_event_at);
  if (silent < DAY_MS) return t("plugins.state.login_expired");
  const n = Math.floor(silent / DAY_MS);
  return t(n === 1 ? "plugins.state.silent1" : "plugins.state.silent", { n });
}

/** Why a plugin does not work, in one line; null while it does. */
export function troubleOf(t: Translate, plugin: Plugin, now: string): Trouble | null {
  switch (plugin.state) {
    case "login_expired":
      return { text: expired(t, plugin, now), remedy: "login" };
    case "failed":
      return { text: t("plugins.state.failed"), remedy: "restart" };
    case "needs_login":
      return { text: t("plugins.state.needs_login"), remedy: "login", quiet: true };
    case "needs_settings":
      return { text: t("plugins.state.needs_settings"), remedy: "settings", quiet: true };
    case "disabled":
      return { text: t("plugins.state.disabled"), remedy: "enable", quiet: true };
    default:
      return plugin.problem === undefined ? null : { text: plugin.problem };
  }
}

export const remedyLabel = (t: Translate, plugin: Plugin, remedy: Remedy) =>
  remedy === "login" ? t(plugin.state === "login_expired" ? "plugins.loginAgain" : "plugins.login") : t(`plugins.${remedy}`);

/** The errors that say which word their `reason` stands for. */
const REASONS = new Set(["bad_address", "not_found", "unsupported", "too_large", "network"]);
const NAMES = new Set(["plugin_failed", "plugin_not_running", "plugin_timeout", "name_taken", "invalid_arguments", "invalid_settings", "conflict", "attachment_too_large", "folder_unreadable"]);
const OUT_OF_REACH = new Set(["not_connected", "connection_lost", "timeout"]);

function sentence(t: Translate, name: string, reason: string, fallback: string): string {
  if (name === "library_unreachable" && REASONS.has(reason)) return t(`plugins.errors.${reason}`);
  if (name === "plugin_invalid") return t(reason === "missing" ? "plugins.errors.missing" : "plugins.errors.plugin_invalid");
  if (NAMES.has(name)) return t(`plugins.errors.${name}`);
  return t(OUT_OF_REACH.has(name) ? "plugins.errors.unreachable" : fallback);
}

/** An error in one sentence, and what the hub said behind “Details”. `fallback`: “Couldn't …” for one without words of its own. */
export function failureText(t: Translate, error: unknown, fallback: string): { readonly message: string; readonly detail: string } {
  const name = error instanceof CoveError ? error.name : "internal";
  const data = error instanceof CoveError ? error.data : {};
  const said = (key: string) => (typeof data[key] === "string" ? data[key] : "");
  return { message: sentence(t, name, said("reason"), fallback), detail: [name, said("field"), said("reason")].filter(Boolean).join(" · ") };
}

/** “Lark · Send a message” for `cove: lark__send`; undefined for any other tool, and once the plugin is gone. */
export function pluginTool(plugins: readonly Plugin[], mcp: { readonly server: string; readonly tool: string } | undefined) {
  if (mcp?.server !== PLUGIN_TOOL_SERVER) return undefined;
  const at = mcp.tool.indexOf("__");
  const plugin = plugins.find((one) => one.key === mcp.tool.slice(0, at));
  const title = plugin?.tools.find((tool) => tool.name === mcp.tool.slice(at + 2))?.title;
  return plugin && title ? { icon: plugin.icon, title: plugin.name + " · " + title } : undefined;
}
