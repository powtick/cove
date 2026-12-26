import { z } from "zod";

/** The manifest is the last file published in a complete backup. */
export const BACKUP_LAYOUT = { dump: "db.dump", bundle: "keys.bundle", manifest: "manifest.json", data: "data" } as const;

/** What the hub reads back of a manifest. Older backups do not name their trigger. */
export const ManifestSchema = z.object({ started_at: z.iso.datetime(), trigger: z.string().optional() });

/** A complete backup, as its directory describes it. */
export interface StoredBackup extends z.infer<typeof ManifestSchema> {
  readonly location: string;
}

/** Only directories named by the backup service participate in startup cleanup. */
export const BACKUP_NAME = /^\d{8}T\d{6}Z-[a-zA-Z0-9-]+$/;

export function backupName(startedAt: Date, id: string): string {
  return `${startedAt
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d+Z$/, "Z")}-${id}`;
}
