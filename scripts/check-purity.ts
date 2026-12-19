#!/usr/bin/env bun
// Cove purity check (the rule table is docs/architecture/checks.md).
//
// Modules registered as pure logic in scripts/pure-modules.json (business rules written as pure functions
// and state machines) take time, randomness and ids from outside and do no I/O. For every registered file:
//   P1 import   only relative imports of other registered pure files, and the packages the registry allows;
//               no dynamic import, no require (type-only imports are fine: the transpiler drops them).
//   P2 clock    no Date.now, argument-less new Date(), performance.now, process.hrtime, Bun.nanoseconds.
//   P3 random   no Math.random, crypto.randomUUID / getRandomValues / randomBytes.
//   P4 io       no fetch, WebSocket, EventSource, XMLHttpRequest, Worker, process.*, Bun.*, Deno.*,
//               localStorage, sessionStorage, indexedDB, document, window, navigator.
//   P5 timer    no setTimeout, setInterval, setImmediate, queueMicrotask, requestAnimationFrame.
//   P6 console  no console.*.
// Code is read through Bun.Transpiler (which prints `new Date()` as `new Date`): types and comments are gone and string contents are blanked
// before matching, so text in comments and strings never counts. Registered paths that do not exist
// yet (planned modules) are skipped.
//
// Usage:
//   bun scripts/check-purity.ts              check this repository
//   bun scripts/check-purity.ts --self-test  run the built-in positive and negative cases

import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const REGISTRY = "scripts/pure-modules.json";
const SOURCE_SUFFIXES = [".ts", ".tsx"];

type Registry = { modules: { path: string; why: string }[]; packages: string[] };

const FORBIDDEN: { rule: string; what: string; pattern: RegExp }[] = [
  { rule: "P2", what: "clock", pattern: /\bDate\.now\b|\bnew\s+Date\b(?!\s*\(\s*[^\s)])|\bperformance\.now\b|\bprocess\.hrtime\b|\bBun\.nanoseconds\b/g },
  { rule: "P3", what: "random", pattern: /\bMath\.random\b|\bcrypto\.(?:randomUUID|getRandomValues|randomBytes)\b/g },
  {
    rule: "P4",
    what: "io",
    pattern: /\bfetch\s*\(|\bnew\s+(?:WebSocket|EventSource|XMLHttpRequest|Worker)\b|\b(?:process|Bun|Deno)\.[A-Za-z_$]|\b(?:localStorage|sessionStorage|indexedDB|document|window|navigator)\b/g,
  },
  { rule: "P5", what: "timer", pattern: /\b(?:setTimeout|setInterval|setImmediate|queueMicrotask|requestAnimationFrame)\s*\(/g },
  { rule: "P6", what: "console", pattern: /\bconsole\.[A-Za-z]+/g },
];

/** Blanks the contents of string and template literals, keeping `${...}` expressions as code. */
export function blankStrings(code: string): string {
  let out = "";
  const templates: number[] = []; // brace depth at which each open template's `${` started
  let depth = 0;
  let i = 0;
  const inTemplateText = () => templates.length > 0 && templates[templates.length - 1] === -1;
  while (i < code.length) {
    const ch = code[i] ?? "";
    if (inTemplateText()) {
      if (ch === "\\") {
        out += "  ";
        i += 2;
      } else if (ch === "`") {
        templates.pop();
        out += ch;
        i += 1;
      } else if (ch === "$" && code[i + 1] === "{") {
        templates[templates.length - 1] = depth;
        depth += 1;
        out += "${";
        i += 2;
      } else {
        out += ch === "\n" ? "\n" : " ";
        i += 1;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      let j = i + 1;
      while (j < code.length && code[j] !== ch && code[j] !== "\n") j += code[j] === "\\" ? 2 : 1;
      out += ch + " ".repeat(Math.max(0, j - i - 1)) + ch;
      i = j + 1;
    } else if (ch === "`") {
      templates.push(-1);
      out += ch;
      i += 1;
    } else {
      if (ch === "{") depth += 1;
      if (ch === "}") {
        depth -= 1;
        if (templates.length > 0 && templates[templates.length - 1] === depth) templates[templates.length - 1] = -1;
      }
      out += ch;
      i += 1;
    }
  }
  return out;
}

function listSources(path: string): string[] {
  if (!existsSync(path)) return [];
  if (statSync(path).isFile()) return SOURCE_SUFFIXES.some((s) => path.endsWith(s)) ? [path] : [];
  return readdirSync(path, { withFileTypes: true }).flatMap((entry) => {
    const full = join(path, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : listSources(full);
    return SOURCE_SUFFIXES.some((s) => entry.name.endsWith(s)) && !/\.(test|spec)\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

function packageAllowed(spec: string, packages: string[]): boolean {
  return packages.some((p) => (p.endsWith("/*") ? spec.startsWith(p.slice(0, -1)) : spec === p || spec.startsWith(`${p}/`)));
}

function resolveRelative(from: string, spec: string): string {
  const base = resolve(dirname(from), spec);
  const candidates = [base, base.replace(/\.js$/, ".ts"), base.replace(/\.js$/, ".tsx"), `${base}.ts`, `${base}.tsx`, join(base, "index.ts")];
  return candidates.find((c) => existsSync(c) && statSync(c).isFile()) ?? base;
}

function checkFile(root: string, file: string, pure: Set<string>, packages: string[]): string[] {
  const errors: string[] = [];
  const where = relative(root, file);
  const code = readFileSync(file, "utf8");
  const transpiler = new Bun.Transpiler({ loader: file.endsWith(".tsx") ? "tsx" : "ts" });
  for (const imp of transpiler.scan(code).imports) {
    if (imp.kind === "dynamic-import" || imp.kind === "require-call") {
      errors.push(`${where}: error P1 import: no dynamic import or require in pure code (${imp.path})`);
    } else if (imp.path.startsWith(".")) {
      const target = resolveRelative(file, imp.path);
      if (!pure.has(target)) errors.push(`${where}: error P1 import: ${imp.path} is not registered as pure in ${REGISTRY}`);
    } else if (!packageAllowed(imp.path, packages)) {
      errors.push(`${where}: error P1 import: package ${imp.path} is not allowed in pure code (allowed: ${packages.join(", ")})`);
    }
  }
  const body = blankStrings(transpiler.transformSync(code));
  for (const { rule, what, pattern } of FORBIDDEN) {
    for (const match of body.matchAll(pattern)) {
      errors.push(`${where}: error ${rule} ${what}: \`${match[0].trim()}\` (take it from outside: clock, random, ids and I/O are injected)`);
    }
  }
  return errors;
}

export function runChecks(root: string): { errors: string[]; files: number; planned: string[] } {
  const registryPath = join(root, REGISTRY);
  if (!existsSync(registryPath)) return { errors: [`${REGISTRY}: error P0 missing registry`], files: 0, planned: [] };
  const registry: Registry = JSON.parse(readFileSync(registryPath, "utf8"));
  const planned = registry.modules.filter((m) => !existsSync(join(root, m.path))).map((m) => m.path);
  const files = registry.modules.flatMap((m) => listSources(join(root, m.path)));
  // Explicitly registered text assets are bundled as data and contain no executable module.
  const textAssets = registry.modules.filter((m) => m.path.endsWith(".txt") || m.path.endsWith(".ps1")).map((m) => join(root, m.path));
  const pure = new Set([...files, ...textAssets]);
  const errors = files.flatMap((file) => checkFile(root, file, pure, registry.packages));
  return { errors, files: files.length, planned };
}

// ---------------------------------------------------------------- self-test

const SELF_TEST_REGISTRY: Registry = {
  modules: [
    { path: "backend/src/ops/", why: "operation table" },
    { path: "backend/src/shared/constants.ts", why: "constants" },
    { path: "deploy/setting.txt", why: "static fixture" },
    { path: "deploy/setup.ps1", why: "installer template" },
    { path: "backend/src/hub/core/", why: "planned, does not exist" },
  ],
  packages: ["zod", "@agent-bridge/*"],
};

const CASES: { name: string; file: string; code: string; expect: string[] }[] = [
  {
    name: "pure-ok",
    file: "backend/src/ops/send.ts",
    code: [
      'import type { Stats } from "node:fs";',
      'import { z } from "zod";',
      'import { uuidV7 } from "@agent-bridge/protocol";',
      'import { HOUR } from "../shared/constants.js";',
      "// Date.now() and console.log in a comment do not count",
      'export const note = "Date.now() and fetch() in a string do not count";',
      "export const at = (now: number, s?: Stats): Date => new Date(now + HOUR + (s ? 0 : 1));",
      "export const id = uuidV7;",
      "export const schema = z.object({ text: z.string() });",
    ].join("\n"),
    expect: [],
  },
  { name: "registered-text", file: "backend/src/ops/a.ts", code: 'import value from "../../../deploy/setting.txt" with { type: "text" }; export default value;', expect: [] },
  { name: "registered-powershell", file: "backend/src/ops/a.ts", code: 'import value from "../../../deploy/setup.ps1" with { type: "text" }; export default value;', expect: [] },
  { name: "unregistered-text", file: "backend/src/ops/a.ts", code: 'import value from "../../../deploy/other.txt" with { type: "text" }; export default value;', expect: ["P1"] },
  { name: "clock", file: "backend/src/ops/a.ts", code: "export const t = (): number => Date.now();\nexport const d = (): Date => new Date();", expect: ["P2", "P2"] },
  // biome-ignore lint/suspicious/noTemplateCurlyInString: source text of a test case, the ${} is meant literally
  { name: "clock-in-template", file: "backend/src/ops/a.ts", code: "export const s = (): string => `at ${Date.now()} ms`;", expect: ["P2"] },
  { name: "random", file: "backend/src/ops/a.ts", code: "export const r = (): number => Math.random();\nexport const u = (): string => crypto.randomUUID();", expect: ["P3", "P3"] },
  { name: "io-fetch", file: "backend/src/ops/a.ts", code: 'export const f = (): Promise<Response> => fetch("https://example.invalid");', expect: ["P4"] },
  { name: "io-process", file: "backend/src/ops/a.ts", code: "export const home = process.env.HOME;", expect: ["P4"] },
  { name: "io-node-import", file: "backend/src/ops/a.ts", code: 'import { readFileSync } from "node:fs";\nexport const read = readFileSync;', expect: ["P1"] },
  { name: "timer", file: "backend/src/ops/a.ts", code: "export const later = (f: () => void): unknown => setTimeout(f, 10);", expect: ["P5"] },
  { name: "console", file: "backend/src/ops/a.ts", code: 'export const log = (): void => console.log("x");', expect: ["P6"] },
  { name: "impure-relative-import", file: "backend/src/ops/a.ts", code: 'import { runDetached } from "../shared/detached.js";\nexport const r = runDetached;', expect: ["P1"] },
  { name: "dynamic-import", file: "backend/src/ops/a.ts", code: 'export const load = (): Promise<unknown> => import("./b.js");', expect: ["P1"] },
  { name: "package-not-allowed", file: "backend/src/ops/a.ts", code: 'import pad from "left-pad";\nexport const p = pad;', expect: ["P1"] },
  { name: "unregistered-file-ok", file: "backend/src/node/clock.ts", code: "export const now = (): number => Date.now();", expect: [] },
  { name: "test-file-ok", file: "backend/src/ops/a.test.ts", code: "export const now = (): number => Date.now();", expect: [] },
];

function selfTest(): boolean {
  let ok = true;
  const report = (name: string, passed: boolean, detail: string) => {
    console.log(`${passed ? "PASS" : "FAIL"} ${name}${passed ? "" : ` (${detail})`}`);
    ok &&= passed;
  };
  // biome-ignore lint/suspicious/noTemplateCurlyInString: source text of a test case, the ${} is meant literally
  const strings = blankStrings('a("x${y}") + `p ${q("z")} r` + \'s\'');
  // biome-ignore lint/suspicious/noTemplateCurlyInString: expected blanked text, the ${} is meant literally
  report("blank-strings", strings === 'a("     ") + `  ${q(" ")}  ` + \' \'', strings);
  for (const c of CASES) {
    const root = mkdtempSync(join(tmpdir(), "check-purity-"));
    try {
      const files: Record<string, string> = {
        [REGISTRY]: JSON.stringify(SELF_TEST_REGISTRY),
        "deploy/setting.txt": "a/b/c",
        "deploy/setup.ps1": "Write-Host hello",
        "deploy/other.txt": "unregistered",
        "backend/src/shared/constants.ts": "export const HOUR = 3_600_000;\n",
        "backend/src/shared/detached.ts": "export const runDetached = (p: Promise<unknown>): void => {\n  p.catch(() => undefined);\n};\n",
        "backend/src/ops/b.ts": "export const b = 1;\n",
        [c.file]: `${c.code}\n`,
      };
      for (const [path, text] of Object.entries(files)) {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), text);
      }
      const { errors, planned } = runChecks(root);
      const got = errors.map((e) => e.split(" error ")[1]?.split(" ")[0] ?? "?").sort();
      const passed = JSON.stringify(got) === JSON.stringify([...c.expect].sort()) && planned.includes("backend/src/hub/core/");
      report(c.name, passed, `expect=${JSON.stringify(c.expect)}, got=${JSON.stringify(errors)}, planned=${JSON.stringify(planned)}`);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
  return ok;
}

if (import.meta.main) {
  if (process.argv.includes("--self-test")) {
    process.exit(selfTest() ? 0 : 1);
  }
  const { errors, files, planned } = runChecks(ROOT);
  for (const line of errors) console.log(line);
  if (errors.length > 0) {
    console.log(`\ncheck-purity: ${errors.length} error`);
    process.exit(1);
  }
  console.log(`check-purity: ok (${files} files${planned.length > 0 ? `; not yet created: ${planned.join(", ")}` : ""})`);
}
