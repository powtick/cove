/**
 * Writes Swift types from JSON Schema.
 *
 * AgentBridgeKit (default, no product flags):
 *   bun run codegen           regenerate AgentBridgeKit types and samples
 *   bun run codegen --check   fail if generated files are out of date
 *
 * Product module (imports `AgentBridgeKit` for foundation and ABP types):
 *   bun tools/codegen/swift.ts --schema <dir> --out <dir> --module <Name> [--external-schema <dir>] [--registry <file>] [--check]
 *
 * The rules are in `tools/codegen/README.md`.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative as relPath } from "node:path";
import { NAMED_SCHEMAS } from "./named.js";
import { SwiftEmitter, typeRegistry } from "./swift/emit.js";
import { generateSwift } from "./swift/index.js";
import { Model } from "./swift/model.js";
import { makeSamples, type Sample } from "./swift/samples.js";
import type { Schema } from "./swift/schema.js";

const USAGE = `Usage:
  bun tools/codegen/swift.ts [--check]
  bun tools/codegen/swift.ts --schema <dir> --out <dir> --module <Name> [--external-schema <dir>] [--registry <file>] [--check]`;

interface ProductArgs {
  schemaDir?: string;
  outDir?: string;
  module?: string;
  externalSchemaDir?: string | null;
  registryOut?: string;
  check: boolean;
  help: boolean;
}

function parseArgs(argv: readonly string[]): ProductArgs {
  const out: ProductArgs = { check: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const take = () => {
      const next = argv[++i];
      if (next === undefined || next.startsWith("--")) {
        console.error(`${arg} requires a value\n${USAGE}`);
        process.exit(1);
      }
      return next;
    };
    switch (arg) {
      case "--check":
        out.check = true;
        break;
      case "--help":
      case "-h":
        out.help = true;
        break;
      case "--schema":
        out.schemaDir = take();
        break;
      case "--out":
        out.outDir = take();
        break;
      case "--module":
        out.module = take();
        break;
      case "--external-schema":
        out.externalSchemaDir = take();
        break;
      case "--no-external-schema":
        out.externalSchemaDir = null;
        break;
      case "--registry":
        out.registryOut = take();
        break;
      default:
        console.error(`unknown argument: ${arg}\n${USAGE}`);
        process.exit(1);
    }
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(USAGE);
  process.exit(0);
}

const isProductMode = args.schemaDir !== undefined || args.outDir !== undefined || args.module !== undefined || args.externalSchemaDir !== undefined || args.registryOut !== undefined;

if (isProductMode) {
  if (!args.schemaDir || !args.outDir || !args.module) {
    console.error(`--schema, --out and --module are all required in product mode\n${USAGE}`);
    process.exit(1);
  }
  const cwd = process.cwd();
  const display = (p: string) => relPath(cwd, p) || p;
  const result = generateSwift({
    schemaDir: args.schemaDir,
    outDir: args.outDir,
    module: args.module,
    ...(args.externalSchemaDir !== undefined ? { externalSchemaDir: args.externalSchemaDir } : {}),
    ...(args.registryOut !== undefined ? { registryOut: args.registryOut } : {}),
    check: args.check,
  });
  if (args.check) {
    if (!result.ok) {
      console.error(`generated Swift for ${args.module} is out of date (${[...result.changed, ...result.stale].map(display).join(", ")})`);
      process.exit(1);
    }
    console.log(`generated Swift for ${args.module} is up to date (${result.total} files)`);
  } else {
    console.log(`wrote ${result.changed.length} and removed ${result.stale.length} of ${result.total} generated files for ${args.module}`);
  }
  process.exit(0);
}

// Default mode: regenerate `AgentBridgeKit` and its round-trip test samples.
const root = join(import.meta.dir, "../..");
const schemaDir = join(root, "schema");
const kit = join(root, "swift/AgentBridgeKit");
const generatedDir = join(kit, "Sources/AgentBridgeKit/Generated");
const testGeneratedDir = join(kit, "Tests/AgentBridgeKitTests/Generated");
const samplesFile = join(kit, "Tests/Samples/schema-samples.json");
const check = args.check;
const relative = (p: string) => p.slice(root.length + 1);

const schemas = new Map<string, Schema>(
  Object.keys(NAMED_SCHEMAS)
    .sort()
    .map((name) => [name, JSON.parse(readFileSync(join(schemaDir, `${name}.json`), "utf8")) as Schema]),
);

const model = new Model(schemas);
const emitter = new SwiftEmitter(model);

/** Extensions generated next to a type: file name → source. */
const extensions = new Map<string, string>([
  ["BackgroundState", emitter.maxItemsExtension("BackgroundState", "ended", "maxEndedTasks")],
  ["SessionPatch", emitter.patchExtension("Session", "SessionPatch")],
  ["SessionStatus", emitter.mergeExtension("SessionStatus")],
]);

/** Generated files: directory → file name → text. */
const outputs = new Map<string, Map<string, string>>([
  [generatedDir, new Map(model.decls.map((d) => [`${d.name}.swift`, emitter.file(d, extensions.get(d.name))]))],
  [testGeneratedDir, new Map([["SchemaTypes.swift", typeRegistry(model, [...schemas.keys()])]])],
]);

// SwiftPM needs file names that are unique within a target: a hand-written file must not take a generated one's name.
function swiftFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? swiftFiles(join(dir, e.name)) : e.name.endsWith(".swift") ? [join(dir, e.name)] : []));
}
for (const [dir, files] of outputs) {
  const target = dirname(dir);
  const clash = existsSync(target) ? swiftFiles(target).filter((f) => !f.startsWith(`${dir}/`) && files.has(basename(f))) : [];
  if (clash.length > 0) {
    console.error(`hand-written files take the names of generated ones: ${clash.map(relative).join(", ")}`);
    process.exit(1);
  }
}

function samplesText(samples: Record<string, Sample[]>): string {
  const entries = Object.entries(samples).map(([name, list]) => `  ${JSON.stringify(name)}: [\n${list.map((s) => `    ${JSON.stringify(s)}`).join(",\n")}\n  ]`);
  return `{\n${entries.join(",\n")}\n}\n`;
}
const samples = samplesText(makeSamples(schemas, NAMED_SCHEMAS));

const stale: string[] = [];
const changed = new Set<string>();
for (const [dir, files] of outputs) {
  const existing = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".swift")) : [];
  for (const f of existing) if (!files.has(f)) stale.push(join(dir, f));
  for (const [f, text] of files) if (!existsSync(join(dir, f)) || readFileSync(join(dir, f), "utf8") !== text) changed.add(join(dir, f));
}
if (!existsSync(samplesFile) || readFileSync(samplesFile, "utf8") !== samples) changed.add(samplesFile);

const total = [...outputs.values()].reduce((n, files) => n + files.size, 1);
if (check) {
  if (stale.length + changed.size > 0) {
    console.error(`generated Swift is out of date (${[...changed, ...stale].map(relative).join(", ")}); run \`bun run codegen\``);
    process.exit(1);
  }
  console.log(`generated Swift is up to date (${total} files)`);
} else {
  for (const [dir, files] of outputs) {
    mkdirSync(dir, { recursive: true });
    for (const [f, text] of files) if (changed.has(join(dir, f))) writeFileSync(join(dir, f), text);
  }
  for (const f of stale) rmSync(f);
  mkdirSync(dirname(samplesFile), { recursive: true });
  if (changed.has(samplesFile)) writeFileSync(samplesFile, samples);
  console.log(`wrote ${changed.size} and removed ${stale.length} of ${total} generated files`);
}
