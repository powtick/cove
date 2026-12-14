// The rules AGENTS.md sets for package code (`packages/*/src`, `adapters/*/src`),
// checked by `bun run check:packages`:
//
// - it imports no Node or Bun module and uses no Bun API;
// - it does no I/O and reads no clock and no randomness: no network, timers,
//   process, console, `Date.now()`, `new Date()` without an argument,
//   `Math.random()` or `crypto`;
// - each package imports only the packages the layering allows, and declares
//   every one of them in `package.json` and `tsconfig.build.json`.
//
// Globals are found with Bun's transpiler: `define` replaces only references
// to the real global (not a local of the same name, a property or a string),
// so what is left of a forbidden global in the output is a use of it.

/** A global package code must not use, and why. */
export const FORBIDDEN_GLOBALS: Readonly<Record<string, string>> = {
  process: "the process (environment, exit, streams)",
  console: "console output",
  Bun: "a Bun API",
  Deno: "a Deno API",
  require: "CommonJS loading",
  fetch: "network I/O",
  XMLHttpRequest: "network I/O",
  WebSocket: "network I/O",
  EventSource: "network I/O",
  setTimeout: "a timer",
  setInterval: "a timer",
  setImmediate: "a timer",
  clearTimeout: "a timer",
  clearInterval: "a timer",
  clearImmediate: "a timer",
  requestAnimationFrame: "a timer",
  performance: "the clock",
  crypto: "randomness",
  window: "the browser",
  self: "the browser",
  document: "the browser",
  navigator: "the browser",
  localStorage: "storage",
  sessionStorage: "storage",
  indexedDB: "storage",
  Worker: "threads",
  globalThis: "the global object (a way around these rules)",
  "import.meta": "the module's own location",
};

/** Uses of globals that are fine only in part: what is forbidden, found in the transpiled output. */
const FORBIDDEN_MEMBERS: readonly { readonly use: string; readonly why: string; readonly pattern: RegExp; readonly source: RegExp }[] = [
  { use: "Date.now()", why: "the clock", pattern: /\b__abp_global_Date__\s*\.\s*now\b/g, source: /\bDate\s*\.\s*now\b/ },
  { use: "new Date() without an argument", why: "the clock", pattern: /\bnew\s+__abp_global_Date__(?:\s*\(\s*\)|(?!\s*\())/g, source: /\bnew\s+Date\b(?:\s*\(\s*\)|(?!\s*\())/ },
  { use: "Date() as a function", why: "the clock", pattern: /(?<!new\s+)\b__abp_global_Date__\s*\(/g, source: /(?<![\w.]|new\s+)Date\s*\(/ },
  { use: "Math.random()", why: "randomness", pattern: /\b__abp_global_Math__\s*\.\s*random\b/g, source: /\bMath\s*\.\s*random\b/ },
];

const sentinel = (name: string) => `__abp_forbidden_${name.replace(".", "_")}__`;

const DEFINE: Record<string, string> = {
  ...Object.fromEntries(Object.keys(FORBIDDEN_GLOBALS).map((name) => [name, sentinel(name)])),
  Date: "__abp_global_Date__",
  Math: "__abp_global_Math__",
};

const SENTINEL = /\b__abp_forbidden_(\w+?)__\b/g;
const SENTINEL_NAMES = new Map(Object.keys(FORBIDDEN_GLOBALS).map((name) => [sentinel(name).slice("__abp_forbidden_".length, -2), name]));

/** A forbidden use in a source file. */
export interface Use {
  /** What is used, as written in the rules (`process`, `Date.now()`, …). */
  readonly use: string;
  readonly why: string;
  /** 1-based line of the first place that looks like it in the source (0 when none is found). */
  readonly line: number;
}

/** The line of the first match of `pattern` outside a comment line, or 0. */
function lineOf(source: string, pattern: RegExp): number {
  const lines = source.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trimStart();
    if (line.startsWith("//") || line.startsWith("*") || line.startsWith("/*")) continue;
    if (pattern.test(lines[i]!)) return i + 1;
  }
  return 0;
}

/** Every use of a forbidden global, or of a forbidden member of `Date` or `Math`, in TypeScript source. */
export function forbiddenUses(source: string): Use[] {
  const out = new Bun.Transpiler({ loader: "ts", define: DEFINE }).transformSync(source);
  const uses: Use[] = [];
  const seen = new Set<string>();
  for (const m of out.matchAll(SENTINEL)) {
    const name = SENTINEL_NAMES.get(m[1]!);
    if (name === undefined || seen.has(name)) continue;
    seen.add(name);
    const escaped = name.replace(".", "\\s*\\.\\s*");
    uses.push({ use: name, why: FORBIDDEN_GLOBALS[name]!, line: lineOf(source, new RegExp(`(?<![\\w$.#])${escaped}(?![\\w$])`)) });
  }
  for (const member of FORBIDDEN_MEMBERS) {
    if (!member.pattern.test(out)) continue;
    member.pattern.lastIndex = 0;
    uses.push({ use: member.use, why: member.why, line: lineOf(source, member.source) });
  }
  return uses;
}

/**
 * Every module specifier a TypeScript source imports or re-exports, type-only
 * imports and `import("…")` types included.
 */
export function importsOf(source: string): string[] {
  // Type-only imports are dropped by the transpiler: make them value imports first (only for scanning).
  const valued = source
    .replace(/^(\s*)import\s+type\s+/gm, "$1import ")
    .replace(/^(\s*)export\s+type\s+\{/gm, "$1export {")
    .replace(/\btype\s+(?=[A-Za-z_$][\w$]*\s*(?:as\s+[A-Za-z_$][\w$]*\s*)?[,}])/g, "");
  const found = new Set(new Bun.Transpiler({ loader: "ts", trimUnusedImports: false }).scan(valued).imports.map((i) => i.path));
  // `import("…")` in a type, outside comments.
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");
  for (const m of code.matchAll(/\bimport\s*\(\s*["']([^"']+)["']\s*\)/g)) found.add(m[1]!);
  return [...found].sort();
}

/** Node's built-in modules, without and with `node:`. */
export function isRuntimeModule(specifier: string, builtins: ReadonlySet<string>): boolean {
  if (specifier.startsWith("node:") || specifier === "bun" || specifier.startsWith("bun:")) return true;
  return builtins.has(specifier) || builtins.has(specifier.split("/")[0]!);
}

/**
 * Which workspace packages each package may import: the layering of AGENTS.md.
 * Keys and values are directories; `adapters/*` stands for every adapter and
 * `packages/*` for every package.
 *
 *   protocol ← term, wire, raw ← adapter ← client, bridge, adapters/* ← conformance
 *                             protocol, wire, bridge ← aggregator ← conformance
 */
export const MAY_IMPORT: Readonly<Record<string, readonly string[]>> = {
  "packages/protocol": [],
  "packages/term": ["packages/protocol"],
  "packages/wire": ["packages/protocol"],
  "packages/raw": ["packages/protocol"],
  "packages/adapter": ["packages/protocol", "packages/term", "packages/wire", "packages/raw"],
  // The client does not depend on the adapter contract.
  "packages/client": ["packages/protocol", "packages/term", "packages/wire", "packages/raw"],
  // The bridge imports no concrete adapter: the product passes them in.
  "packages/bridge": ["packages/protocol", "packages/term", "packages/wire", "packages/raw", "packages/adapter"],
  // The aggregator uses the bridge's Store interface, timeline, pages and client front; it imports no adapter.
  "packages/aggregator": ["packages/protocol", "packages/wire", "packages/bridge"],
  // Adapters depend only on the protocol, the terminal helpers and the adapter contract.
  "adapters/*": ["packages/protocol", "packages/term", "packages/adapter"],
  "packages/conformance": ["packages/*", "adapters/*"],
};

/** Runtime dependencies a package may have besides workspace packages (AGENTS.md, "Dependencies"). */
export const RUNTIME_DEPENDENCIES: ReadonlySet<string> = new Set(["zod"]);

/** Whether package `dir` may import package `other` (both directories). */
export function mayImport(dir: string, other: string): boolean | undefined {
  const rule = MAY_IMPORT[dir] ?? (dir.startsWith("adapters/") ? MAY_IMPORT["adapters/*"] : undefined);
  if (rule === undefined) return undefined;
  const group = `${other.split("/")[0]}/*`;
  return rule.includes(other) || rule.includes(group);
}

/** A use of a forbidden global that is fine after all, with the reason. */
export interface Allowance {
  /** Repository-relative path of the file. */
  readonly file: string;
  /** The use, as {@link Use.use} names it. */
  readonly use: string;
  readonly reason: string;
}

/** The exceptions: none so far. Each needs a reason a reviewer agrees with. */
export const ALLOWED: readonly Allowance[] = [];
