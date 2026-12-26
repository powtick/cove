// Domain settings (docs/architecture/tables.md `domain_settings`, api.md `domain/update_settings`): the checks the
// schema cannot make, and the first values when the domain is made. Pure; whether the backup directory is writable
// is asked of the file system by the caller (`dir_unwritable`).
import type * as z from "zod";

import { type AutomationsSettingsSchema, type BackupSettingsSchema, type ConnectionSettingsSchema, domainNameFits, SETTING_DEFAULTS } from "../../ops/index.js";
import { isAbsolutePathFor } from "../../shared/path-forms.js";
import { type Outcome, ok, refuse } from "../outcome.js";

export type BackupSettings = z.infer<typeof BackupSettingsSchema>;
export type ConnectionSettings = z.infer<typeof ConnectionSettingsSchema>;
export type AutomationsSettings = z.infer<typeof AutomationsSettingsSchema>;

/** A setting that fails a check, by field name (`invalid_settings { field }`). */
export interface SettingProblem {
  readonly error: "invalid_settings";
  readonly field: string;
}

/** The backup directory has to be an absolute path on the hub's device. */
export function backupProblem(value: BackupSettings, platform: string): SettingProblem | undefined {
  if (!isAbsolutePathFor(platform, value.path) || value.path.includes("\0")) return { error: "invalid_settings", field: "path" };
  return undefined;
}

/** A domain name as stored: trimmed, not empty and not too long. */
export function domainName(typed: string): Outcome<string> {
  const name = typed.trim();
  if (name === "") return refuse("invalid_params");
  return domainNameFits(name) ? ok(name) : refuse("name_too_long");
}

export interface InitialSettings {
  readonly name: { readonly name: string };
  readonly backup: BackupSettings;
  readonly connection: ConnectionSettings;
  readonly automations: AutomationsSettings;
  readonly recovery: { readonly method: "random" | "passphrase" };
}

/** What `cove hub setup` writes: the defaults, backups under the data directory unless the hub's config says otherwise. */
export function initialSettings(input: {
  readonly name: string;
  readonly backup_path: string;
  readonly recovery: "random" | "passphrase";
  readonly connection?: Partial<ConnectionSettings> | undefined;
}): InitialSettings {
  return {
    name: { name: input.name },
    backup: { ...SETTING_DEFAULTS.backup, path: input.backup_path },
    connection: { ...SETTING_DEFAULTS.connection, ...input.connection },
    automations: { ...SETTING_DEFAULTS.automations },
    recovery: { method: input.recovery },
  };
}
