// `domain_settings` (docs/architecture/tables.md): one row per kind, each with its own `version`. Values are checked
// against the `ops/` schemas when read, so a bad row fails loudly instead of reaching a client.
import * as z from "zod";

import { AutomationsSettingsSchema, BackupSettingsSchema, ConnectionSettingsSchema, SETTING_DEFAULTS } from "../../../ops/index.js";
import type { SqlRunner } from "../../../platform/db.js";
import type { InitialSettings } from "../../domain/settings.js";
import { int, json, text } from "./row.js";

const VALUES = {
  name: z.object({ name: z.string() }),
  backup: BackupSettingsSchema,
  connection: ConnectionSettingsSchema,
  automations: AutomationsSettingsSchema,
  recovery: z.object({ method: z.enum(["random", "passphrase"]) }),
} as const;

type Key = keyof typeof VALUES;
type Values = { readonly [K in Key]: z.infer<(typeof VALUES)[K]> };

export type StoredSettings = { readonly [K in Key]: { readonly value: Values[K]; readonly version: number } };

/** A pre-migration backup cannot assume the current shape of any setting. */
export async function hasDomainSettings(db: SqlRunner): Promise<boolean> {
  const present = await db.query<{ readonly present: boolean }>("select to_regclass('public.domain_settings') is not null as present");
  return present.rows[0]?.present === true && (await db.query("select 1 from domain_settings limit 1")).rows.length > 0;
}

/** Every setting; `undefined` before `cove hub setup` wrote them. */
export async function readSettings(db: SqlRunner): Promise<StoredSettings | undefined> {
  const rows = (await db.query("select key, value, version from domain_settings")).rows;
  const by = new Map(rows.map((r) => [text(r, "key"), { value: json(r, "value"), version: int(r, "version") }]));
  const name = pick(by, "name", VALUES.name);
  const backup = pick(by, "backup", VALUES.backup);
  const connection = pick(by, "connection", VALUES.connection);
  // A domain set up by the previous release, on a database this one had already migrated, has no such row.
  const automations = pick(by, "automations", VALUES.automations) ?? { value: SETTING_DEFAULTS.automations, version: 1 };
  const recovery = pick(by, "recovery", VALUES.recovery);
  if (name === undefined || backup === undefined || connection === undefined || recovery === undefined) return undefined;
  return { name, backup, connection, automations, recovery };
}

function pick<T>(by: ReadonlyMap<string, { value: unknown; version: number }>, key: Key, schema: z.ZodType<T>): { value: T; version: number } | undefined {
  const row = by.get(key);
  return row === undefined ? undefined : { value: schema.parse(row.value), version: row.version };
}

/** Writes the first values (`cove hub setup`); a domain already set up keeps its own. */
export async function insertSettings(tx: SqlRunner, initial: InitialSettings, now: Date): Promise<void> {
  const at = now.toISOString();
  for (const key of ["name", "backup", "connection", "automations", "recovery"] as const) {
    await tx.query("insert into domain_settings (key, value, version, created_at, updated_at) values ($1, $2::text::jsonb, 1, $3, $3) on conflict (key) do nothing", [
      key,
      JSON.stringify(initial[key]),
      at,
    ]);
  }
}

/** One kind of setting replaced at `version`. */
export interface SettingWrite<K extends Exclude<Key, "recovery">> {
  readonly key: K;
  readonly value: Values[K];
  /** `undefined`: the last write wins (`domain/rename`). */
  readonly version: number | undefined;
}

/** Replaces one kind at `version`; the new version, or `undefined` when the given one is stale. */
export async function updateSetting<K extends Exclude<Key, "recovery">>(tx: SqlRunner, write: SettingWrite<K>, now: Date): Promise<number | undefined> {
  const at = now.toISOString();
  const updated = await tx.query("update domain_settings set value = $2::text::jsonb, version = version + 1, updated_at = $4 where key = $1 and ($3::int is null or version = $3) returning version", [
    write.key,
    JSON.stringify(VALUES[write.key].parse(write.value)),
    write.version ?? null,
    at,
  ]);
  const row = updated.rows[0];
  return row === undefined ? undefined : int(row, "version");
}
