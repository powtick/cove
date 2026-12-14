// Applies the rules of rules.ts to every package of a workspace: `packages/*`
// and `adapters/*` with a `package.json`.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, join, relative } from "node:path";

import { ALLOWED, type Allowance, forbiddenUses, importsOf, isRuntimeModule, mayImport, RUNTIME_DEPENDENCIES } from "./rules.js";

/** Something a package does that its rules do not allow. */
export interface Problem {
  /** Repository-relative path. */
  readonly path: string;
  /** 1-based line, 0 when not known. */
  readonly line: number;
  readonly message: string;
}

/** What was checked. */
export interface Report {
  readonly packages: number;
  readonly files: number;
  readonly problems: readonly Problem[];
}

interface Package {
  /** Directory relative to the root, `packages/bridge` for example. */
  readonly dir: string;
  readonly name: string;
  readonly dependencies: Readonly<Record<string, string>>;
}

const BUILTINS: ReadonlySet<string> = new Set(builtinModules);

function readJson(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
}

function packagesOf(root: string): Package[] {
  const out: Package[] = [];
  for (const group of ["packages", "adapters"]) {
    const base = join(root, group);
    if (!existsSync(base)) continue;
    for (const entry of readdirSync(base).sort()) {
      const manifest = join(base, entry, "package.json");
      if (!existsSync(manifest)) continue;
      const json = readJson(manifest);
      out.push({ dir: `${group}/${entry}`, name: String(json.name), dependencies: (json.dependencies ?? {}) as Record<string, string> });
    }
  }
  return out;
}

function sourceFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .sort()
    .flatMap((entry) => {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) return sourceFiles(path);
      return /\.(?:ts|mts)$/.test(entry) && !entry.endsWith(".d.ts") ? [path] : [];
    });
}

/** The package a bare specifier names: `zod`, `@agent-bridge/bridge` (subpaths dropped). */
function packageName(specifier: string): string {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]!;
}

/** The directories `tsconfig.build.json` references, relative to the root. */
function references(root: string, pkg: Package): string[] | undefined {
  const path = join(root, pkg.dir, "tsconfig.build.json");
  if (!existsSync(path)) return undefined;
  const refs = (readJson(path).references ?? []) as { path: string }[];
  return refs.map((r) => relative(root, dirname(join(root, pkg.dir, r.path))));
}

/** Checks every package under `root`; `allowed` are the exceptions to the rules on globals. */
export function checkWorkspace(root: string, allowed: readonly Allowance[] = ALLOWED): Report {
  const problems: Problem[] = [];
  const problem = (path: string, line: number, message: string) => problems.push({ path, line, message });
  const packages = packagesOf(root);
  const byName = new Map(packages.map((p) => [p.name, p]));
  const used = new Set<Allowance>();
  let files = 0;

  for (const pkg of packages) {
    const manifest = `${pkg.dir}/package.json`;
    if (mayImport(pkg.dir, pkg.dir) === undefined) {
      problem(manifest, 0, `${pkg.dir} has no place in the layering (tools/package-check/rules.ts, MAY_IMPORT)`);
      continue;
    }
    // Declared dependencies: workspace packages the layering allows, and the runtime dependencies there may be.
    const workspaceDeps = new Set<string>();
    for (const name of Object.keys(pkg.dependencies)) {
      const dep = byName.get(name);
      if (dep) {
        workspaceDeps.add(dep.dir);
        if (!mayImport(pkg.dir, dep.dir)) problem(manifest, 0, `${pkg.dir} may not depend on ${dep.dir} (AGENTS.md, Layering)`);
      } else if (name.startsWith("@agent-bridge/")) problem(manifest, 0, `${name} is not a package of this workspace`);
      else if (!RUNTIME_DEPENDENCIES.has(name)) problem(manifest, 0, `${name} is not an allowed runtime dependency (AGENTS.md, Dependencies)`);
    }
    // The build's project references are the same workspace packages.
    const refs = references(root, pkg);
    if (refs === undefined) problem(`${pkg.dir}/tsconfig.build.json`, 0, "missing");
    else {
      for (const dir of workspaceDeps) if (!refs.includes(dir)) problem(`${pkg.dir}/tsconfig.build.json`, 0, `no reference to ${dir}, which package.json depends on`);
      for (const dir of refs) if (!workspaceDeps.has(dir)) problem(`${pkg.dir}/tsconfig.build.json`, 0, `references ${dir}, which package.json does not depend on`);
    }
    // The sources.
    const src = join(root, pkg.dir, "src");
    for (const file of sourceFiles(src)) {
      files++;
      const path = relative(root, file);
      const source = readFileSync(file, "utf8");
      for (const specifier of importsOf(source)) {
        if (specifier.startsWith(".")) {
          const target = relative(src, join(dirname(file), specifier));
          if (target.startsWith("..")) problem(path, 0, `imports ${specifier}, outside ${pkg.dir}/src`);
        } else if (isRuntimeModule(specifier, BUILTINS)) problem(path, 0, `imports ${specifier}: package code uses no Node or Bun module`);
        else if (!(packageName(specifier) in pkg.dependencies)) problem(path, 0, `imports ${specifier}, which ${manifest} does not declare`);
      }
      for (const use of forbiddenUses(source)) {
        const allowance = allowed.find((a) => a.file === path && a.use === use.use);
        if (allowance) used.add(allowance);
        else problem(path, use.line, `uses ${use.use} (${use.why}): package code does no I/O and reads no clock or randomness`);
      }
    }
  }
  for (const a of allowed) if (!used.has(a)) problem(a.file, 0, `allows ${a.use}, which it no longer uses: remove the exception`);
  return { packages: packages.length, files, problems };
}
