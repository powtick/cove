// The backup service over a hub's data directory, for the running hub and for a migration beside it.
import type { SqlDatabase } from "../../platform/db.js";
import { LocalBackupTarget } from "../backup/local-target.js";
import { BackupService } from "../backup/service.js";
import { DataDirSources } from "../backup/sources.js";
import { recordedFingerprint } from "../db/schema.js";
import { backupLayout, type HubPaths } from "./layout.js";
import type { HubMachine } from "./start.js";

export interface BackupContext {
  readonly paths: HubPaths;
  readonly machine: Pick<HubMachine, "clock" | "newId" | "randomBytes" | "runner" | "localOffset">;
  readonly db: SqlDatabase;
  readonly hub: { readonly id: string; readonly version: string };
  readonly databaseUrl: string;
  /** The environment `pg_dump` runs in. */
  readonly env: Readonly<Record<string, string>>;
  readonly onChanged: () => void;
  readonly onError: (task: string, error: unknown) => void;
}

export function makeBackups({ paths, machine, db, hub, databaseUrl, env, onChanged, onError }: BackupContext): BackupService {
  return new BackupService({
    db,
    clock: machine.clock,
    newId: machine.newId,
    randomBytes: machine.randomBytes,
    sources: new DataDirSources({ layout: backupLayout(paths), databaseUrl, runner: machine.runner, env }),
    targetFor: (path) => new LocalBackupTarget(path),
    localOffset: machine.localOffset,
    identity: async (recorded) => ({ hub_id: hub.id, hub_version: hub.version, schema_fingerprint: recorded ?? (await recordedFingerprint(db)) }),
    migrationBackupPath: paths.backups,
    onChanged,
    onError,
  });
}
