// What a plugin's row and its process together mean to a person. Pure.
import type { Plugin, PluginLogin, PluginManifest, PluginSettings, PluginState } from "../../../ops/index.js";
import { compareVersions } from "../../../shared/release.js";
import type { LibraryRow, PluginRow } from "../../db/repos/plugins.js";
import type { RunnerPhase } from "./runner.js";

/** What only the running hub knows of a plugin. */
export interface PluginLive {
  readonly phase: RunnerPhase;
  readonly failure?: string | undefined;
  readonly problem?: string | undefined;
  readonly login?: PluginLogin | undefined;
}

function isSet(value: PluginSettings[string] | undefined): boolean {
  return typeof value === "boolean" || (value !== undefined && value.length > 0);
}

export function settingsComplete(manifest: PluginManifest, settings: PluginSettings): boolean {
  return manifest.config.every((field) => field.required !== true || isSet(settings[field.key]));
}

/** Whether it can work: signed in where that is needed, and nothing it requires left empty. */
export function canWork(row: Pick<PluginRow, "manifest" | "account" | "login_expired" | "settings">): boolean {
  return (!row.manifest.login || (row.account !== null && !row.login_expired)) && settingsComplete(row.manifest, row.settings);
}

export function pluginState(row: PluginRow, live: PluginLive | undefined): PluginState {
  if (!row.enabled) return "disabled";
  if (live?.failure !== undefined) return "failed";
  if (row.manifest.login && row.account === null) return "needs_login";
  if (row.manifest.login && row.login_expired) return "login_expired";
  if (!settingsComplete(row.manifest, row.settings)) return "needs_settings";
  return live?.phase === "ready" ? "running" : "starting";
}

/** The version its library has, when that is newer. */
function updateOf(row: PluginRow, library: LibraryRow | undefined): string | undefined {
  const offer = library?.offers.find((one) => one.path === row.library?.path && one.manifest.id === row.manifest.id);
  return offer !== undefined && compareVersions(offer.manifest.version, row.manifest.version) > 0 ? offer.manifest.version : undefined;
}

export function pluginView(row: PluginRow, live: PluginLive | undefined, library: LibraryRow | undefined, lastEventAt?: string): Plugin {
  const { manifest } = row;
  const update = updateOf(row, library);
  const state = pluginState(row, live);
  const problem = state === "failed" ? live?.failure : state === "running" ? live?.problem : undefined;
  return {
    id: row.id,
    kind: manifest.id,
    key: row.key,
    name: manifest.name,
    description: manifest.description,
    ...(row.icon === null ? {} : { icon: row.icon }),
    installed_version: manifest.version,
    ...(update === undefined ? {} : { update }),
    ...(row.library === null ? {} : { library: row.library.id }),
    ...(row.account === null ? {} : { account: row.account }),
    state,
    ...(problem === undefined ? {} : { problem }),
    ...(live?.login === undefined ? {} : { login: live.login }),
    ...(state !== "login_expired" || lastEventAt === undefined ? {} : { last_event_at: lastEventAt }),
    tools: manifest.tools.map(({ name, title }) => ({ name, title })),
    has_login: manifest.login,
    has_settings: manifest.config.length > 0,
    created_at: row.created_at,
    version: row.version,
  };
}
