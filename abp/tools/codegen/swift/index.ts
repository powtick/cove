/**
 * Product-facing entry point for generating Swift `Codable` types from a
 * directory of JSON Schema files (`<Name>.json`).
 *
 * Generated types for any module other than `AgentBridgeKit` import
 * `AgentBridgeKit` for foundation types (`JSONValue`, `JSONObject`,
 * `Timestamp`, `Patch`, `Capabilities`), coding helpers, and any external
 * `$ref`s into ABP's own schemas.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

import { type EmitOptions, SwiftEmitter, typeRegistry } from "./emit.js";
import { type Decl, Model, type ModelOptions } from "./model.js";
import type { Schema } from "./schema.js";

export { type Decl, type EmitOptions, Model, type ModelOptions, type Schema, SwiftEmitter, typeRegistry };

const ABP_SCHEMA_DIR = join(import.meta.dir, "../../../schema");
const DEFAULT_EXTERNAL_IGNORE = new Set(["method-categories.json"]);

/** Loads every `<Name>.json` schema file in `dir`, keyed by `<Name>`. */
export function loadSchemaDir(dir: string, ignore: ReadonlySet<string> = new Set()): Map<string, Schema> {
  const entries = readdirSync(dir)
    .filter((f) => f.endsWith(".json") && !ignore.has(f))
    .sort();
  return new Map(entries.map((file) => [file.slice(0, -5), JSON.parse(readFileSync(join(dir, file), "utf8")) as Schema]));
}

export interface RenderSwiftOptions {
  /**
   * Target Swift module name (default `"AgentBridgeKit"`). Any other module
   * imports `AgentBridgeKit` and uses an `@generated` header.
   */
  readonly module?: string;
  /** Read-only external schemas used to resolve `$ref`s without emitting Swift files for them. */
  readonly externalSchemas?: ReadonlyMap<string, Schema>;
  /** Override the generated file header comment. */
  readonly header?: string;
  /** Override the `import` list in each generated file. */
  readonly imports?: readonly string[];
  /** Extra Swift extension blocks appended to `<Name>.swift`. */
  readonly extensions?: ReadonlyMap<string, string>;
}

export interface RenderSwiftResult {
  readonly model: Model;
  /** Generated Swift files: `<Name>.swift` → source text. */
  readonly files: Map<string, string>;
  readonly header?: string;
  readonly imports: readonly string[];
}

/** Default header comment for a generated product module. */
export function productHeader(module: string): string {
  return `// @generated for ${module} by ABP Swift codegen. Do not edit.\n// swift-format-ignore-file\n`;
}

/** Renders Swift source files in memory for every schema in `schemas`. */
export function renderSwift(schemas: ReadonlyMap<string, Schema>, options: RenderSwiftOptions = {}): RenderSwiftResult {
  const module = options.module ?? "AgentBridgeKit";
  const isKit = module === "AgentBridgeKit";
  const imports = options.imports ?? (isKit ? ["Foundation"] : ["AgentBridgeKit", "Foundation"]);
  const header = options.header ?? (isKit ? undefined : productHeader(module));
  const model = new Model(schemas, { ...(options.externalSchemas ? { external: options.externalSchemas } : {}) });
  const emitter = new SwiftEmitter(model, { ...(header === undefined ? {} : { header }), imports });
  const files = new Map(model.decls.map((d) => [`${d.name}.swift`, emitter.file(d, options.extensions?.get(d.name))]));
  return { model, files, ...(header === undefined ? {} : { header }), imports };
}

export interface GenerateSwiftOptions {
  /** Directory of `<Name>.json` JSON Schema files. */
  readonly schemaDir: string;
  /** Directory where `<Name>.swift` files are written. */
  readonly outDir: string;
  /** Target Swift module name (e.g. `"AtriumKit"`). Defaults to `"AgentBridgeKit"`. */
  readonly module?: string;
  /**
   * Optional directory of external schemas (such as ABP's `schema/`). Defaults
   * to ABP's own `schema/` when `module !== "AgentBridgeKit"`. Pass `null` to
   * disable external schema lookup.
   */
  readonly externalSchemaDir?: string | null;
  /** Optional path to write a test type-registry Swift file (`SchemaTypes.swift`). */
  readonly registryOut?: string;
  /** Compare only: do not write or delete files. */
  readonly check?: boolean;
  /** Override the generated file header comment. */
  readonly header?: string;
  /** Extra Swift extension blocks appended to `<Name>.swift`. */
  readonly extensions?: ReadonlyMap<string, string>;
  /** File names inside `schemaDir` to skip. */
  readonly ignoreFiles?: readonly string[];
}

export interface GenerateSwiftResult {
  readonly ok: boolean;
  readonly total: number;
  readonly changed: readonly string[];
  readonly stale: readonly string[];
  readonly model: Model;
}

function swiftFilesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? swiftFilesUnder(join(dir, e.name)) : e.name.endsWith(".swift") ? [join(dir, e.name)] : []));
}

/**
 * Generates (or checks) Swift files on disk for a JSON Schema directory.
 * Throws if a hand-written Swift file in the parent target takes the name of a
 * generated file.
 */
export function generateSwift(options: GenerateSwiftOptions): GenerateSwiftResult {
  const schemaDir = resolve(options.schemaDir);
  const outDir = resolve(options.outDir);
  const module = options.module ?? "AgentBridgeKit";
  const isKit = module === "AgentBridgeKit";

  const schemas = loadSchemaDir(schemaDir, new Set(options.ignoreFiles ?? []));
  let externalSchemas: Map<string, Schema> | undefined;
  if (options.externalSchemaDir === null) {
    externalSchemas = undefined;
  } else if (options.externalSchemaDir !== undefined) {
    externalSchemas = loadSchemaDir(resolve(options.externalSchemaDir), DEFAULT_EXTERNAL_IGNORE);
  } else if (!isKit && existsSync(ABP_SCHEMA_DIR)) {
    externalSchemas = loadSchemaDir(ABP_SCHEMA_DIR, DEFAULT_EXTERNAL_IGNORE);
  }

  const rendered = renderSwift(schemas, {
    module,
    ...(externalSchemas ? { externalSchemas } : {}),
    ...(options.header === undefined ? {} : { header: options.header }),
    ...(options.extensions ? { extensions: options.extensions } : {}),
  });

  const outputs = new Map<string, Map<string, string>>([[outDir, rendered.files]]);
  if (options.registryOut !== undefined) {
    const registryPath = resolve(options.registryOut);
    const registryImports = isKit ? ["AgentBridgeKit", "Foundation"] : [module, "AgentBridgeKit", "Foundation"].sort();
    const registryText = typeRegistry(rendered.model, [...schemas.keys()].sort(), {
      ...(rendered.header === undefined ? {} : { header: rendered.header }),
      imports: registryImports,
    });
    outputs.set(dirname(registryPath), new Map([[basename(registryPath), registryText]]));
  }

  // SwiftPM requires unique file names within a target.
  for (const [dir, files] of outputs) {
    const target = dirname(dir);
    const clash = existsSync(target) ? swiftFilesUnder(target).filter((f) => !f.startsWith(`${dir}/`) && files.has(basename(f))) : [];
    if (clash.length > 0) {
      throw new Error(`hand-written files take the names of generated ones: ${clash.join(", ")}`);
    }
  }

  const stale: string[] = [];
  const changed: string[] = [];
  for (const [dir, files] of outputs) {
    const existing = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".swift")) : [];
    // Only delete stale `.swift` files inside the generated types directory (not a shared directory holding a single registry file).
    if (dir === outDir) {
      for (const f of existing) if (!files.has(f)) stale.push(join(dir, f));
    }
    for (const [f, text] of files) {
      const full = join(dir, f);
      if (!existsSync(full) || readFileSync(full, "utf8") !== text) changed.push(full);
    }
  }

  const total = [...outputs.values()].reduce((n, files) => n + files.size, 0);
  if (options.check) {
    return { ok: stale.length + changed.length === 0, total, changed, stale, model: rendered.model };
  }

  for (const [dir, files] of outputs) {
    mkdirSync(dir, { recursive: true });
    for (const [f, text] of files) {
      const full = join(dir, f);
      if (changed.includes(full)) writeFileSync(full, text);
    }
  }
  for (const f of stale) rmSync(f);
  return { ok: true, total, changed, stale, model: rendered.model };
}
