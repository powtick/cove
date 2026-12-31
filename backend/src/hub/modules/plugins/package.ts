// What an uploaded folder or a repository contains (docs/architecture/plugins.md §3): a plugin library, with one plugin
// per folder under `plugins/`, or a single plugin.

import { utf8DecodeStrict } from "@agent-bridge/protocol";
import { PluginLibraryFileSchema, type PluginManifest, PluginManifestSchema, type PluginOffer } from "../../../ops/index.js";
import type { Archive } from "../../../platform/archive.js";
import { sha256Hex } from "../../../platform/crypto.js";
import { UNRELEASED_VERSION } from "../../../shared/build.js";
import { PLUGIN_SKILL_MAX_BYTES } from "../../../shared/constants.js";
import { compareVersions } from "../../../shared/release.js";
import { type Outcome, ok, refuse } from "../../outcome.js";

export const MANIFEST_FILE = "cove-plugin.json";
export const LIBRARY_FILE = "cove-library.json";

import { normalizeIcon } from "./icon.js";

export interface PackageContent {
  readonly name: string;
  readonly single: boolean;
  /** The folder in the archive everything is under: an archive of a commit has one, an uploaded folder none. */
  readonly root: string;
  readonly offers: readonly PluginOffer[];
  readonly skipped: readonly { readonly path: string; readonly reason: string }[];
  /** Pictures by their id. */
  readonly icons: ReadonlyMap<string, Uint8Array>;
}

/** `""`, or the archive's one top folder with a `/`: wherever `file` is. */
function rootOf(paths: readonly string[], file: string): string | undefined {
  if (paths.includes(file)) return "";
  const nested = paths.find((path) => path.endsWith(`/${file}`) && path.split("/").length === 2);
  return nested?.slice(0, -file.length);
}

async function readJson(archive: Archive, path: string): Promise<unknown> {
  const bytes = await archive.bytes(path);
  if (bytes === undefined) return undefined;
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return undefined;
  }
}

type Read = { readonly ok: true; readonly offer: PluginOffer; readonly icon?: Uint8Array } | { readonly ok: false; readonly field: string; readonly reason: string };

function unusable(field: string, reason: string): Read {
  return { ok: false, field, reason };
}

/** Whether the plugin needs a newer hub; a build without a release version runs everything. */
function hubIsOlder(manifest: PluginManifest, hubVersion: string): boolean {
  return manifest.cove !== undefined && hubVersion !== UNRELEASED_VERSION && compareVersions(hubVersion, manifest.cove) < 0;
}

/** A plugin's `SKILL.md`, with `\n` line ends; `undefined` when agents could not use it. */
export function skillText(bytes: Uint8Array): string | undefined {
  const text = bytes.byteLength > PLUGIN_SKILL_MAX_BYTES ? undefined : utf8DecodeStrict(bytes)?.replaceAll("\r\n", "\n");
  const header = text === undefined ? undefined : /^---\n([\s\S]*?)\n---\n/.exec(text)?.[1];
  return header !== undefined && /^description: *\S/m.test(header) ? text : undefined;
}

/** The one line of a skill that says when to use it. */
export function skillUse(skill: string | undefined): string | undefined {
  return skill && /^description: *(\S.*?) *$/m.exec(skill)?.[1]?.replace(/^(["'])(.*)\1$/, "$2");
}

const inFolder = (path: string) => path.replace(/^\.\//, "");

async function readPlugin(archive: Archive, folder: string, path: string, hubVersion: string): Promise<Read> {
  const raw = await readJson(archive, folder + MANIFEST_FILE);
  if (raw === undefined) return unusable(MANIFEST_FILE, "it is not valid JSON");
  const parsed = PluginManifestSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return unusable(issue?.path.join(".") || MANIFEST_FILE, issue?.message ?? "invalid");
  }
  const manifest = parsed.data;
  if (hubIsOlder(manifest, hubVersion)) return unusable("cove", `it needs Cove ${manifest.cove} or later`);
  if (manifest.skill !== undefined) {
    const skill = await archive.bytes(folder + inFolder(manifest.skill));
    if (skill === undefined) return unusable("skill", `there is no ${manifest.skill}`);
    if (skillText(skill) === undefined) return unusable("skill", "it must be a SKILL.md of at most 32 KB that starts with a header with a description");
  }
  if (manifest.icon === undefined) return { ok: true, offer: { path, manifest } };
  const original = await archive.bytes(folder + inFolder(manifest.icon));
  if (original === undefined) return unusable("icon", "there is no " + manifest.icon);
  try {
    const icon = normalizeIcon(original, manifest.icon_ground);
    return { ok: true, offer: { path, manifest, icon: sha256Hex(icon) }, icon };
  } catch (error) {
    return unusable("icon", error instanceof Error ? error.message : "invalid PNG");
  }
}

/** `reason: "missing"`: neither a library nor a plugin. */
export async function inspectPackage(archive: Archive, hubVersion: string): Promise<Outcome<PackageContent>> {
  const icons = new Map<string, Uint8Array>();
  const keep = (read: Extract<Read, { ok: true }>) => {
    if (read.icon !== undefined && read.offer.icon !== undefined) icons.set(read.offer.icon, read.icon);
    return read.offer;
  };
  const libraryRoot = rootOf(archive.paths, LIBRARY_FILE);
  if (libraryRoot === undefined) {
    const root = rootOf(archive.paths, MANIFEST_FILE);
    if (root === undefined) return refuse("plugin_invalid", { field: MANIFEST_FILE, reason: "missing" });
    const read = await readPlugin(archive, root, "", hubVersion);
    if (!read.ok) return refuse("plugin_invalid", { field: read.field, reason: read.reason });
    return ok({ name: read.offer.manifest.name, single: true, root, offers: [keep(read)], skipped: [], icons });
  }
  const library = PluginLibraryFileSchema.safeParse(await readJson(archive, libraryRoot + LIBRARY_FILE));
  if (!library.success) return refuse("plugin_invalid", { field: LIBRARY_FILE, reason: library.error.issues[0]?.message ?? "invalid" });
  const inside = `${libraryRoot}plugins/`;
  const folders = archive.paths.filter((path) => path.startsWith(inside) && path.endsWith(`/${MANIFEST_FILE}`) && path.slice(inside.length).split("/").length === 2);
  const offers: PluginOffer[] = [];
  const skipped: { path: string; reason: string }[] = [];
  for (const file of folders.sort()) {
    const folder = file.slice(0, -MANIFEST_FILE.length);
    const path = folder.slice(libraryRoot.length, -1);
    const read = await readPlugin(archive, folder, path, hubVersion);
    if (!read.ok) skipped.push({ path, reason: `${read.field}: ${read.reason}` });
    else if (offers.some((offer) => offer.manifest.id === read.offer.manifest.id)) skipped.push({ path, reason: `id: another plugin is called ${read.offer.manifest.id}` });
    else offers.push(keep(read));
  }
  return ok({ name: library.data.name, single: false, root: libraryRoot, offers, skipped, icons });
}
