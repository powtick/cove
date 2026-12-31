// SQL imports are embedded in the single-file hub. Only append new migrations.
import { sha256Hex } from "../../../platform/crypto.js";
import sql0 from "./0001_abp_store.sql" with { type: "text" };
import sql1 from "./0002_core.sql" with { type: "text" };
import sql2 from "./0003_updates.sql" with { type: "text" };
import sql3 from "./0004_push.sql" with { type: "text" };
import sql4 from "./0005_automations_plugins.sql" with { type: "text" };
import sql5 from "./0006_task_options.sql" with { type: "text" };
import sql6 from "./0007_topics.sql" with { type: "text" };
import sql7 from "./0008_inbox.sql" with { type: "text" };
import sql8 from "./0009_topic_homes.sql" with { type: "text" };
import sql9 from "./0010_plugin_approvals.sql" with { type: "text" };
import sql10 from "./0011_inbox_plugins.sql" with { type: "text" };
import sql11 from "./0012_plugin_events.sql" with { type: "text" };

export interface SchemaFile {
  readonly name: string;
  readonly sql: string;
}

export function loadSchemaFiles(): readonly SchemaFile[] {
  return [
    { name: "0001_abp_store.sql", sql: sql0 },
    { name: "0002_core.sql", sql: sql1 },
    { name: "0003_updates.sql", sql: sql2 },
    { name: "0004_push.sql", sql: sql3 },
    { name: "0005_automations_plugins.sql", sql: sql4 },
    { name: "0006_task_options.sql", sql: sql5 },
    { name: "0007_topics.sql", sql: sql6 },
    { name: "0008_inbox.sql", sql: sql7 },
    { name: "0009_topic_homes.sql", sql: sql8 },
    { name: "0010_plugin_approvals.sql", sql: sql9 },
    { name: "0011_inbox_plugins.sql", sql: sql10 },
    { name: "0012_plugin_events.sql", sql: sql11 },
  ];
}

export const SCHEMA_RANGE = { min: 12, max: 13 } as const;
export const BASELINE = { version: 4, fingerprint: "1facd1e56682336a85dc22ea6f704dd7835f2a8d0b3ffc31f91321b2895bcff4" } as const;

export function migrations(files: readonly SchemaFile[]) {
  const ordered = files
    .map(({ name, sql }) => {
      const match = /^(\d{4})_[a-z0-9_]+\.sql$/.exec(name);
      if (!match) throw new Error(`invalid migration name: ${name}`);
      return { version: Number(match[1]), checksum: sha256Hex(sql), sql };
    })
    .sort((a, b) => a.version - b.version);
  if (ordered.some((file, i) => file.version !== i + 1)) throw new Error("migration numbers must be consecutive from 0001");
  return ordered;
}
