// `plugins` and `plugin_libraries` (docs/architecture/tables.md §3.10). Only `lockPlugin` and `pluginsToRun` read the
// sealed credentials.
import * as z from "zod";

import {
  type PluginAccount,
  PluginAccountSchema,
  type PluginLibrary,
  type PluginManifest,
  PluginManifestSchema,
  type PluginOffer,
  PluginOfferSchema,
  type PluginSettings,
} from "../../../ops/index.js";
import { PluginSettingsSchema } from "../../../ops/types/plugin-settings.js";
import type { SealedSecret } from "../../../platform/crypto.js";
import type { SqlRow, SqlRunner } from "../../../platform/db.js";
import { first, flag, IDS, idList, int, iso, json, text, textOrNull } from "./row.js";

export interface PluginRow {
  /** Extra runtimes have their own id internally and share the installation on the wire. */
  readonly installation?: string;
  readonly id: string;
  readonly library: { readonly id: string; readonly path: string } | null;
  readonly key: string;
  /** The folder it runs from, under the hub's `plugins/installed/`. */
  readonly folder: string;
  readonly manifest: PluginManifest;
  readonly icon: string | null;
  readonly account: PluginAccount | null;
  readonly settings: PluginSettings;
  readonly login_expired: boolean;
  readonly enabled: boolean;
  readonly cursor: string | null;
  readonly version: number;
  readonly created_at: string;
}

export interface PrivatePluginRow extends PluginRow {
  readonly sealed: SealedSecret | undefined;
}

const COLUMNS = "id, library_id, library_path, key, folder, manifest, icon, account, settings, login_expired, enabled, cursor, version, created_at";
const PRIVATE = `${COLUMNS}, secrets_ciphertext, secrets_nonce`;

function pluginRow(row: SqlRow): PluginRow {
  const library = textOrNull(row, "library_id");
  const account = json(row, "account");
  return {
    id: text(row, "id"),
    ...(row.plugin_id != null && { installation: text(row, "plugin_id") }),
    library: library === null ? null : { id: library, path: textOrNull(row, "library_path") ?? "" },
    key: text(row, "key"),
    folder: text(row, "folder"),
    manifest: PluginManifestSchema.parse(json(row, "manifest")),
    icon: textOrNull(row, "icon"),
    account: account === null || account === undefined ? null : PluginAccountSchema.parse(account),
    settings: PluginSettingsSchema.parse(json(row, "settings")),
    login_expired: flag(row, "login_expired"),
    enabled: flag(row, "enabled"),
    cursor: textOrNull(row, "cursor"),
    version: int(row, "version"),
    created_at: iso(row, "created_at"),
  };
}

function privateRow(row: SqlRow): PrivatePluginRow {
  const { secrets_ciphertext: ciphertext, secrets_nonce: nonce } = row;
  return { ...pluginRow(row), sealed: ciphertext instanceof Uint8Array && nonce instanceof Uint8Array ? { ciphertext, nonce } : undefined };
}

/** By id or by short name. */
export async function findPlugin(db: SqlRunner, ref: string): Promise<PluginRow | undefined> {
  const row = first((await db.query(`select ${COLUMNS} from plugins where id = $1 or key = $1`, [ref])).rows);
  return row && pluginRow(row);
}

const EXTRA = "a.id,a.plugin_id,p.library_id,p.library_path,p.key,p.folder,p.manifest,p.icon,a.account,a.settings,a.login_expired,a.enabled,a.cursor,a.version,a.created_at";
const JOIN = "plugin_accounts a join plugins p on p.id=a.plugin_id";
const extra = (id: string) => id.startsWith("account:");
export function installation(row: PluginRow) {
  return row.installation ?? row.id;
}
export function dataKey(row: PluginRow) {
  return row.installation ? row.id : row.key;
}

export async function accountRows(db: SqlRunner, plugins: readonly string[]): Promise<PluginRow[]> {
  if (!plugins.length) return [];
  return (await db.query("select " + EXTRA + " from " + JOIN + " where a.plugin_id = any($1::text[]) order by a.id", [[...plugins]])).rows.map(pluginRow);
}
export async function runtime(db: SqlRunner, id: string): Promise<PluginRow | undefined> {
  if (!extra(id)) return findPlugin(db, id);
  const row = first((await db.query("select " + EXTRA + " from " + JOIN + " where a.id=$1", [id])).rows);
  return row && pluginRow(row);
}
export async function addSlot(tx: SqlRunner, plugin: string, uuid: string, now: Date) {
  const id = "account:" + uuid;
  await tx.query("insert into plugin_accounts(id,plugin_id,created_at,updated_at) values ($1,$2,$3,$3)", [id, plugin, now.toISOString()]);
  return id;
}
export async function deleteSlot(tx: SqlRunner, id: string) {
  await tx.query("delete from plugin_accounts where id=$1", [id]);
}
export async function lockPlugin(tx: SqlRunner, id: string): Promise<PrivatePluginRow | undefined> {
  if (extra(id)) {
    const row = first((await tx.query("select " + EXTRA + ",a.secrets_ciphertext,a.secrets_nonce from " + JOIN + " where a.id=$1 for update of p,a", [id])).rows);
    return row && privateRow(row);
  }
  const row = first((await tx.query(`select ${PRIVATE} from plugins where id = $1 for update`, [id])).rows);
  return row && privateRow(row);
}

export async function pluginsToRun(db: SqlRunner): Promise<PrivatePluginRow[]> {
  const first = (await db.query(`select ${PRIVATE} from plugins where enabled order by id`)).rows.map(privateRow);
  const rest = (
    await db.query(
      "select " + EXTRA + ",a.secrets_ciphertext,a.secrets_nonce from " + JOIN + " where a.enabled and a.account is not null and a.account->>'id' is distinct from p.account->>'id' order by a.id",
    )
  ).rows.map(privateRow);
  return [...first, ...rest];
}

export async function pluginsById(db: SqlRunner, ids: readonly string[]): Promise<PluginRow[]> {
  return (await db.query(`select ${COLUMNS} from plugins where id in ${IDS} order by id`, [idList(ids)])).rows.map(pluginRow);
}

export async function listPlugins(db: SqlRunner, after: string | undefined, limit: number): Promise<PluginRow[]> {
  return (await db.query(`select ${COLUMNS} from plugins where ($1::text is null or id > $1) order by id limit $2`, [after ?? null, limit])).rows.map(pluginRow);
}

export type NewPlugin = Pick<PluginRow, "id" | "library" | "key" | "folder" | "manifest" | "icon">;

export async function insertPlugin(tx: SqlRunner, row: NewPlugin, now: Date): Promise<void> {
  await tx.query(
    `insert into plugins (id, library_id, library_path, key, folder, manifest, icon, settings, login_expired, enabled, version, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6::text::jsonb, $7, '{}', false, true, 1, $8, $8)`,
    [row.id, row.library?.id ?? null, row.library?.path ?? null, row.key, row.folder, JSON.stringify(row.manifest), row.icon, now.toISOString()],
  );
}

/** What changes on a plugin its caller has locked. */
export interface PluginChange {
  readonly library?: PluginRow["library"];
  readonly folder?: string;
  readonly manifest?: PluginManifest;
  readonly icon?: string | null;
  readonly account?: PluginAccount | null;
  readonly sealed?: SealedSecret | null;
  readonly settings?: PluginSettings;
  readonly login_expired?: boolean;
  readonly enabled?: boolean;
  readonly cursor?: string | null;
}

/** `edit`: somebody changed it, so whoever still shows the old one gets `conflict`. What the plugin reports itself is none. */
export async function changePlugin(tx: SqlRunner, id: string, to: PluginChange, now: Date, edit = true): Promise<void> {
  const values: (string | boolean | Uint8Array | null)[] = [id, now.toISOString()];
  const sets = ["updated_at = $2", ...(edit ? ["version = version + 1"] : [])];
  const set = (column: string, value: string | boolean | Uint8Array | null, cast = "") => {
    values.push(value);
    sets.push(`${column} = $${values.length}${cast}`);
  };
  const setJson = (column: string, value: object | null) => set(column, value === null ? null : JSON.stringify(value), "::text::jsonb");
  if (to.library !== undefined) {
    set("library_id", to.library?.id ?? null);
    set("library_path", to.library?.path ?? null);
  }
  if (to.folder !== undefined) set("folder", to.folder);
  if (to.manifest !== undefined) setJson("manifest", to.manifest);
  if (to.icon !== undefined) set("icon", to.icon);
  if (to.account !== undefined) setJson("account", to.account);
  if (to.sealed !== undefined) {
    set("secrets_ciphertext", to.sealed?.ciphertext ?? null);
    set("secrets_nonce", to.sealed?.nonce ?? null);
  }
  if (to.settings !== undefined) setJson("settings", to.settings);
  if (to.login_expired !== undefined) set("login_expired", to.login_expired);
  if (to.enabled !== undefined) set("enabled", to.enabled);
  if (to.cursor !== undefined) set("cursor", to.cursor);
  await tx.query(`update ${extra(id) ? "plugin_accounts" : "plugins"} set ${sets.join(", ")} where id = $1`, values);
}

/** Receiving moves on without a new `version`: it is no edit. */
export async function moveCursor(tx: SqlRunner, id: string, cursor: string): Promise<void> {
  await tx.query(extra(id) ? "update plugin_accounts set cursor = $2 where id = $1" : "update plugins set cursor = $2 where id = $1", [id, cursor]);
}

export async function deletePlugin(tx: SqlRunner, id: string): Promise<boolean> {
  return (await tx.query("delete from plugins where id = $1", [id])).count === 1;
}

/** The plugins installed from a library. */
export async function pluginsFrom(db: SqlRunner, library: string): Promise<string[]> {
  return (await db.query("select id from plugins where library_id = $1 order by id", [library])).rows.map((row) => text(row, "id"));
}

export async function pluginFolders(db: SqlRunner): Promise<string[]> {
  return (await db.query("select folder from plugins")).rows.map((row) => text(row, "folder"));
}

/** The pictures of the installed plugins and of those the libraries offer. */
export async function iconsInUse(db: SqlRunner): Promise<string[]> {
  const installed = (await db.query("select icon from plugins where icon is not null")).rows.map((row) => text(row, "icon"));
  const libraries = (await db.query(`select ${LIBRARY} from plugin_libraries`)).rows.map(libraryRow);
  return [...installed, ...libraries.flatMap((library) => library.offers.flatMap((offer) => offer.icon ?? []))];
}

export interface LibraryRow extends PluginLibrary {
  readonly commit: string;
}

const LIBRARY = "id, url, name, single, commit_id, offers, skipped, checked_at";
const Offers = z.array(PluginOfferSchema);
const Skipped = z.array(z.object({ path: z.string(), reason: z.string() }));

function libraryRow(row: SqlRow): LibraryRow {
  return {
    id: text(row, "id"),
    url: text(row, "url"),
    name: text(row, "name"),
    single: flag(row, "single"),
    commit: text(row, "commit_id"),
    offers: Offers.parse(json(row, "offers")),
    skipped: Skipped.parse(json(row, "skipped")),
    checked_at: iso(row, "checked_at"),
  };
}

export async function getLibrary(db: SqlRunner, id: string): Promise<LibraryRow | undefined> {
  const row = first((await db.query(`select ${LIBRARY} from plugin_libraries where id = $1`, [id])).rows);
  return row && libraryRow(row);
}

export async function libraryByUrl(db: SqlRunner, url: string): Promise<LibraryRow | undefined> {
  const row = first((await db.query(`select ${LIBRARY} from plugin_libraries where url = $1`, [url])).rows);
  return row && libraryRow(row);
}

export async function listLibraries(db: SqlRunner, after: string | undefined, limit: number): Promise<LibraryRow[]> {
  return (await db.query(`select ${LIBRARY} from plugin_libraries where ($1::text is null or id > $1) order by id limit $2`, [after ?? null, limit])).rows.map(libraryRow);
}

export async function librariesById(db: SqlRunner, ids: readonly string[]): Promise<Map<string, LibraryRow>> {
  const { rows } = await db.query(`select ${LIBRARY} from plugin_libraries where id in ${IDS}`, [idList(ids)]);
  return new Map(rows.map((row) => [text(row, "id"), libraryRow(row)]));
}

export interface LibraryContent {
  readonly name: string;
  readonly single: boolean;
  readonly commit: string;
  readonly offers: readonly PluginOffer[];
  readonly skipped: readonly Readonly<PluginLibrary["skipped"][number]>[];
}

export async function saveLibrary(db: SqlRunner, row: LibraryContent & { readonly id: string; readonly url: string }, now: Date): Promise<LibraryRow> {
  const { rows } = await db.query(
    `insert into plugin_libraries (id, url, name, single, commit_id, offers, skipped, checked_at, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6::text::jsonb, $7::text::jsonb, $8, $8, $8)
     on conflict (url) do update set name = excluded.name, single = excluded.single, commit_id = excluded.commit_id, offers = excluded.offers,
       skipped = excluded.skipped, checked_at = excluded.checked_at, updated_at = excluded.updated_at
     returning ${LIBRARY}`,
    [row.id, row.url, row.name, row.single, row.commit, JSON.stringify(row.offers), JSON.stringify(row.skipped), now.toISOString()],
  );
  const saved = first(rows);
  if (saved === undefined) throw new Error("no library row returned");
  return libraryRow(saved);
}

export async function deleteLibrary(db: SqlRunner, id: string): Promise<boolean> {
  return (await db.query("delete from plugin_libraries where id = $1", [id])).count === 1;
}
