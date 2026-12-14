import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { forbiddenUses, importsOf, isRuntimeModule, mayImport } from "../rules.js";
import { checkWorkspace } from "../workspace.js";

const uses = (source: string) => forbiddenUses(source).map((u) => u.use);

describe("forbidden globals", () => {
  test("I/O, timers, the process, the clock and randomness are found", () => {
    expect(uses("export const f = () => fetch('https://example.com');")).toEqual(["fetch"]);
    expect(uses("setTimeout(() => {}, 1); clearTimeout(t); setInterval(f, 5);")).toEqual(["setTimeout", "clearTimeout", "setInterval"]);
    expect(uses("const home = process.env.HOME; console.log(home);")).toEqual(["process", "console"]);
    expect(uses("const f = Bun.file('x');")).toEqual(["Bun"]);
    expect(uses("const id = crypto.randomUUID();")).toEqual(["crypto"]);
    expect(uses("const g = globalThis.fetch;")).toEqual(["globalThis"]);
    expect(uses("const here = import.meta.url;")).toEqual(["import.meta"]);
    expect(uses("const now = Date.now();")).toEqual(["Date.now()"]);
    expect(uses("const a = new Date(); const b = new Date;")).toEqual(["new Date() without an argument"]);
    expect(uses("const s = Date();")).toEqual(["Date() as a function"]);
    expect(uses("const r = Math.random();")).toEqual(["Math.random()"]);
  });

  test("the line of the first use is reported", () => {
    expect(forbiddenUses("// Date.now() in a comment\nconst a = 1;\nconst now = Date.now();\n")).toEqual([{ use: "Date.now()", why: "the clock", line: 3 }]);
  });

  test("comments, strings, locals, properties and allowed members are not uses", () => {
    const clean = `
      // process.exit(1), console.log(), Date.now() and fetch() in a comment
      /** setTimeout(…) in a doc comment */
      const text = "Math.random() and new Date() in a string";
      const template = \`fetch \${text}\`;
      function f(process: number, console: string) { return process + console.length; }
      class A { fetch(x: number) { return x; } #require() {} readonly setTimeout = 1; }
      const o = { crypto: 1, process: 2 };
      export const g = (x: { process: number }) => x.process + o.crypto;
      const t = new Date(0).toISOString(); const p = Date.parse(t); const u = Date.UTC(2026, 0);
      const m = Math.max(1, 2) + Math.floor(1.5);
      const re = /process|console/g;
    `;
    expect(forbiddenUses(clean)).toEqual([]);
  });
});

describe("imports", () => {
  test("value, type-only, re-exports, side effects and import() types", () => {
    const source = `
      import { a } from "@agent-bridge/protocol";
      import type { B } from "@agent-bridge/wire";
      import { type C, d } from "@agent-bridge/term";
      import { type E } from "@agent-bridge/raw";
      export type { F } from "@agent-bridge/adapter";
      export { type G as H } from "@agent-bridge/client";
      export * from "./local.js";
      import "./side-effect.js";
      type I = import("@agent-bridge/bridge").Bridge;
      // import { z } from "@agent-bridge/aggregator";
      const lazy = () => import("@agent-bridge/conformance");
      export const x = [a, d];
    `;
    expect(importsOf(source)).toEqual([
      "./local.js",
      "./side-effect.js",
      "@agent-bridge/adapter",
      "@agent-bridge/bridge",
      "@agent-bridge/client",
      "@agent-bridge/conformance",
      "@agent-bridge/protocol",
      "@agent-bridge/raw",
      "@agent-bridge/term",
      "@agent-bridge/wire",
    ]);
  });

  test("Node and Bun modules", () => {
    const builtins = new Set(builtinModules);
    for (const m of ["node:fs", "fs", "fs/promises", "path", "bun", "bun:sqlite", "node:sqlite"]) expect(isRuntimeModule(m, builtins)).toBe(true);
    for (const m of ["zod", "@agent-bridge/protocol", "./fs.js"]) expect(isRuntimeModule(m, builtins)).toBe(false);
  });
});

describe("layering", () => {
  test("as AGENTS.md draws it", () => {
    expect(mayImport("packages/protocol", "packages/term")).toBe(false);
    expect(mayImport("packages/term", "packages/protocol")).toBe(true);
    expect(mayImport("packages/client", "packages/wire")).toBe(true);
    expect(mayImport("packages/client", "packages/adapter")).toBe(false);
    expect(mayImport("packages/bridge", "packages/adapter")).toBe(true);
    expect(mayImport("packages/bridge", "adapters/echo")).toBe(false);
    expect(mayImport("packages/aggregator", "packages/bridge")).toBe(true);
    expect(mayImport("packages/aggregator", "packages/adapter")).toBe(false);
    expect(mayImport("adapters/codex", "packages/adapter")).toBe(true);
    expect(mayImport("adapters/codex", "packages/bridge")).toBe(false);
    expect(mayImport("adapters/codex", "packages/client")).toBe(false);
    expect(mayImport("packages/conformance", "adapters/echo")).toBe(true);
    expect(mayImport("packages/conformance", "packages/aggregator")).toBe(true);
    expect(mayImport("packages/newcomer", "packages/protocol")).toBeUndefined();
  });
});

describe("a workspace", () => {
  const dirs: string[] = [];
  afterAll(() => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });

  /** A workspace of the given files (paths relative to its root); objects are written as JSON. */
  const workspace = (files: Record<string, string | object>) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "abp-package-check-")));
    dirs.push(root);
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), typeof content === "string" ? content : JSON.stringify(content));
    }
    return root;
  };
  const pkg = (name: string, dependencies: Record<string, string> = {}) => ({ name: `@agent-bridge/${name}`, dependencies });
  const refs = (...dirs: string[]) => ({ references: dirs.map((d) => ({ path: `../../${d}/tsconfig.build.json` })) });
  const base = {
    "packages/protocol/package.json": pkg("protocol", { zod: "^4" }),
    "packages/protocol/tsconfig.build.json": refs(),
    "packages/protocol/src/index.ts": 'import * as z from "zod";\nexport const s = z.string();\n',
    "packages/wire/package.json": pkg("wire", { "@agent-bridge/protocol": "workspace:*" }),
    "packages/wire/tsconfig.build.json": refs("packages/protocol"),
    "packages/wire/src/index.ts": 'import { s } from "@agent-bridge/protocol";\nexport const t = s;\n',
  };
  const messages = (root: string, allowed?: Parameters<typeof checkWorkspace>[1]) => checkWorkspace(root, allowed).problems.map((p) => `${p.path}${p.line ? `:${p.line}` : ""}: ${p.message}`);

  test("one that keeps the rules", () => {
    const report = checkWorkspace(workspace(base));
    expect([report.packages, report.files, report.problems]).toEqual([2, 2, []]);
  });

  test("undeclared imports, missing and extra references, and the layering", () => {
    const root = workspace({
      ...base,
      "packages/wire/tsconfig.build.json": refs(),
      "packages/wire/src/index.ts": 'import { s } from "@agent-bridge/protocol";\nimport { z } from "zod";\nexport const t = [s, z];\n',
      "packages/protocol/package.json": pkg("protocol", { zod: "^4", "@agent-bridge/wire": "workspace:*", lodash: "^4" }),
    });
    expect(messages(root)).toEqual([
      "packages/protocol/package.json: packages/protocol may not depend on packages/wire (AGENTS.md, Layering)",
      "packages/protocol/package.json: lodash is not an allowed runtime dependency (AGENTS.md, Dependencies)",
      "packages/protocol/tsconfig.build.json: no reference to packages/wire, which package.json depends on",
      "packages/wire/tsconfig.build.json: no reference to packages/protocol, which package.json depends on",
      "packages/wire/src/index.ts: imports zod, which packages/wire/package.json does not declare",
    ]);
  });

  test("Node modules, imports from outside the package, forbidden globals and allowances", () => {
    const root = workspace({
      ...base,
      "packages/wire/src/index.ts": 'import { readFileSync } from "node:fs";\nimport { s } from "../../protocol/src/index.js";\nexport const t = () => [s, readFileSync, Date.now()];\n',
      "packages/wire/src/log.ts": "export const log = (m: string) => console.log(m);\n",
    });
    expect(messages(root)).toEqual([
      "packages/wire/src/index.ts: imports ../../protocol/src/index.js, outside packages/wire/src",
      "packages/wire/src/index.ts: imports node:fs: package code uses no Node or Bun module",
      "packages/wire/src/index.ts:3: uses Date.now() (the clock): package code does no I/O and reads no clock or randomness",
      "packages/wire/src/log.ts:1: uses console (console output): package code does no I/O and reads no clock or randomness",
    ]);
    const allowed = [
      { file: "packages/wire/src/log.ts", use: "console", reason: "a test" },
      { file: "packages/wire/src/index.ts", use: "fetch", reason: "no longer used" },
    ];
    expect(messages(root, allowed).slice(2)).toEqual([
      "packages/wire/src/index.ts:3: uses Date.now() (the clock): package code does no I/O and reads no clock or randomness",
      "packages/wire/src/index.ts: allows fetch, which it no longer uses: remove the exception",
    ]);
  });

  test("a package the layering does not know", () => {
    const root = workspace({ ...base, "packages/extra/package.json": pkg("extra"), "packages/extra/tsconfig.build.json": refs() });
    expect(messages(root)).toEqual(["packages/extra/package.json: packages/extra has no place in the layering (tools/package-check/rules.ts, MAY_IMPORT)"]);
  });
});
