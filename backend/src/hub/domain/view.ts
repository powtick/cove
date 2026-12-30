// The `Domain` clients see (docs/architecture/api.md §1.6): settings rows, the hub's identity and addresses, the
// latest backup and the update state. Pure; `domain/get`, the writes that return the domain and the `domain` topic
// build it here.
import type { Domain } from "../../ops/index.js";
import type { AutomationsSettings } from "./settings.js";

/** A `domain_settings` row whose `value` has been checked against its schema. */
export interface SettingRow<T> {
  readonly value: T;
  readonly version: number;
}

/** The latest `backups` row. */
export interface BackupRecord {
  readonly state: "running" | "ok" | "failed";
  readonly started_at: string;
  readonly finished_at: string | null;
  readonly size_bytes: number | null;
  readonly error_name: string | null;
}

export interface DomainFacts {
  readonly hub_id: string;
  readonly hub_version: string;
  readonly install: Domain["install"];
  readonly addrs: readonly string[];
  readonly lan_first?: boolean | undefined;
  readonly fingerprint: string;
  readonly name: string;
  readonly logo?: string | undefined;
  readonly backup: SettingRow<Domain["settings"]["backup"]["value"]>;
  readonly connection: SettingRow<Domain["settings"]["connection"]["value"]>;
  readonly automations: SettingRow<AutomationsSettings>;
  readonly recovery_method: Domain["recovery_method"];
  /** Whether a backup runs now. */
  readonly backup_running: boolean;
  /** The latest finished backup, if any. */
  readonly last_backup?: BackupRecord | undefined;
  readonly update?: Domain["update"] | undefined;
}

export function domainView(facts: DomainFacts): Domain {
  const backup: Domain["backup"] = { running: facts.backup_running };
  const last = facts.last_backup;
  if (last !== undefined && last.state !== "running") {
    backup.last = { at: last.finished_at ?? last.started_at, ok: last.state === "ok" };
    if (last.size_bytes !== null) backup.last.size_bytes = last.size_bytes;
    if (last.error_name !== null) backup.last.error = last.error_name;
  }
  return {
    hub_id: facts.hub_id,
    name: facts.name,
    ...(facts.logo !== undefined && { logo: facts.logo }),
    hub_version: facts.hub_version,
    install: facts.install,
    addrs: [...facts.addrs],
    ...(facts.lan_first && { lan_first: true }),
    fingerprint: facts.fingerprint,
    settings: {
      backup: { value: { ...facts.backup.value }, version: facts.backup.version },
      connection: { value: { ...facts.connection.value }, version: facts.connection.version },
      automations: { value: { ...facts.automations.value }, version: facts.automations.version },
    },
    update: facts.update ?? {},
    backup,
    recovery_method: facts.recovery_method,
  };
}
