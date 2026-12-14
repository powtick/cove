/**
 * Writes the JSON Schema of every cross-language type to `schema/`, one
 * file per type, generated from the zod schemas in the packages.
 *
 *   bun run schema           regenerate
 *   bun run schema --check   fail if `schema/` is out of date
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { METHOD_CATEGORIES, METHOD_CATEGORY_NAMES, toJsonSchemas } from "@agent-bridge/protocol";

import { NAMED_SCHEMAS } from "./named.js";

const dir = join(import.meta.dir, "../../schema");
const check = process.argv.includes("--check");

const files = new Map(
  Object.entries(toJsonSchemas(NAMED_SCHEMAS))
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([name, schema]) => [`${name}.json`, `${JSON.stringify(schema, null, 2)}\n`]),
);

// The method classification table (11.3) as data next to the schemas: products authorize by it.
files.set(
  "method-categories.json",
  `${JSON.stringify({ description: "The category of every client-to-bridge method. Terminal input frames are terminal.write; extension methods are classified by the product.", categories: [...METHOD_CATEGORY_NAMES], methods: METHOD_CATEGORIES }, null, 2)}\n`,
);

const existing = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")) : [];
const stale = existing.filter((f) => !files.has(f));
const changed = [...files].filter(([f, text]) => !existsSync(join(dir, f)) || readFileSync(join(dir, f), "utf8") !== text).map(([f]) => f);

if (check) {
  if (stale.length + changed.length > 0) {
    console.error(`schema/ is out of date (${[...changed, ...stale].join(", ")}); run \`bun run schema\``);
    process.exit(1);
  }
  console.log(`schema/ is up to date (${files.size} files)`);
} else {
  mkdirSync(dir, { recursive: true });
  for (const f of stale) rmSync(join(dir, f));
  for (const f of changed) writeFileSync(join(dir, f), files.get(f)!);
  console.log(`wrote ${changed.length} and removed ${stale.length} of ${files.size} schema files`);
}
