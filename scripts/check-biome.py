#!/usr/bin/env python3
"""Check of Cove's Biome rule configuration (rule table in docs/architecture/checks.md).

All Biome rules Cove adds live in the overrides of biome.jsonc, cover only Cove's code, and abp/ keeps its own rules.
In the default mode biome.jsonc is checked statically:
  L1  Every override's includes can only land in Cove's directories (backend/, desktop/, scripts/) or these package.json
      files; they cannot start with `**/` or touch abp/.
  L2  Rules in overrides only use error or off (biome ci doesn't fail on warn, so warn is as good as not wired up);
      info-level rules that only report are only allowed for rules registered in INFO_ALLOWED.

--self-test:
  1. a few broken configs check that L1 and L2 are reported;
  2. copies the repository's biome.jsonc into a temporary directory, writes a batch of positive and negative sample
     source files and runs Biome once, checking per file that the rules reported are exactly the expected ones;
  3. puts the same bad code under abp/, removes the overrides and runs again; the two results must be identical (Cove's
     rules don't change abp/'s result).

Any error exits with code 1.
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BIOME = ROOT / "node_modules/.bin/biome"

COVE_PREFIXES = ("backend/", "desktop/", "scripts/")
COVE_MANIFESTS = {"package.json", "backend/package.json", "desktop/package.json"}
# Rules that may report at `info` (shown, not failing) while existing code catches up; each with the reason.
INFO_ALLOWED = {
    "noUnsafeTypeAssertion": "desktop/src: the prototype's sample data moves to real schemas first",
}
LEVELS = {"error", "off", "info", "warn", "on"}


def strip_jsonc(text: str) -> str:
    """Drop // and /* */ comments outside strings, then trailing commas."""
    out: list[str] = []
    i, quote = 0, False
    while i < len(text):
        ch = text[i]
        if quote:
            out.append(ch)
            if ch == "\\":
                out.append(text[i + 1])
                i += 2
                continue
            if ch == '"':
                quote = False
        elif ch == '"':
            quote = True
            out.append(ch)
        elif text.startswith("//", i):
            while i < len(text) and text[i] != "\n":
                i += 1
            continue
        elif text.startswith("/*", i):
            i = text.index("*/", i) + 2
            continue
        else:
            out.append(ch)
        i += 1
    return re.sub(r",(\s*[}\]])", r"\1", "".join(out))


def load_config(path: Path) -> dict:
    return json.loads(strip_jsonc(path.read_text(encoding="utf-8")))


def rule_levels(rules: dict):
    """Yield (group, rule, level) for every rule setting under linter.rules."""
    for group, entries in rules.items():
        if not isinstance(entries, dict):
            continue
        for rule, setting in entries.items():
            level = setting.get("level") if isinstance(setting, dict) else setting
            yield group, rule, level


def check_config(config: dict) -> list[str]:
    errors: list[str] = []
    for n, override in enumerate(config.get("overrides", []), 1):
        for pattern in override.get("includes", []):
            target = pattern.lstrip("!")
            if target in COVE_MANIFESTS or target.startswith(COVE_PREFIXES):
                continue
            errors.append(f"biome.jsonc: error L1 override[{n}] includes `{pattern}`, which is not in a Cove directory: Cove's rules only cover backend/, desktop/, scripts/ and these package.json files")
        for group, rule, level in rule_levels(override.get("linter", {}).get("rules", {})):
            if level in {"error", "off"}:
                continue
            if level == "info" and rule in INFO_ALLOWED:
                continue
            errors.append(f"biome.jsonc: error L2 override[{n}] sets {group}/{rule} to `{level}`: Cove's rules only use error or off, and info-level rules that only report must be registered in INFO_ALLOWED first")
    return errors


# ---------------------------------------------------------------- self-test


def run_biome(tmp: Path, config: dict) -> dict[str, set[str]]:
    """Lint `tmp` with `config`; return {path: {"rule" or "rule:info"}} for every file with diagnostics."""
    (tmp / "biome.json").write_text(json.dumps(config), encoding="utf-8")
    proc = subprocess.run(
        [str(BIOME), "lint", "--reporter=json", "--max-diagnostics=none", "--colors=off", "."],
        cwd=tmp,
        capture_output=True,
        text=True,
    )
    found: dict[str, set[str]] = {}
    for diag in json.loads(proc.stdout)["diagnostics"]:
        path = diag.get("location", {}).get("path")
        if not path:
            raise RuntimeError(f"biome failed: {diag.get('message')}")
        rule = diag["category"].rsplit("/", 1)[-1]
        found.setdefault(path, set()).add(rule if diag["severity"] == "error" else f"{rule}:{diag['severity']}")
    return found


def lines_fn(name: str, n: int) -> str:
    body = "".join(f"  total += {i};\n" for i in range(n))
    return f"export function {name}(): number {{\n  let total = 0;\n{body}  return total;\n}}\n"


def nested(depth: int, name: str) -> str:
    opening = "".join(f"{'  ' * (i + 1)}if (a > {i}) {{\n" for i in range(depth))
    closing = "".join(f"{'  ' * (i + 1)}}}\n" for i in reversed(range(depth)))
    return f"export function {name}(a: number): number {{\n  let n = 0;\n{opening}{'  ' * (depth + 1)}n += 1;\n{closing}  return n;\n}}\n"


def complex_fn(name: str) -> str:
    blocks = "".join(f"  if (a > {i}) {{\n    if (a < {i + 9}) {{\n      if (a !== {i + 3}) {{\n        if (a !== {i + 4}) {{\n          n += 1;\n        }}\n      }}\n    }}\n  }}\n" for i in range(3))
    return f"export function {name}(a: number): number {{\n  let n = 0;\n{blocks}  return n;\n}}\n"


BAD_CODE = (
    "// @ts-ignore\n"
    "export function bad(a: any): string {\n"
    "  console.log(process.env.HOME);\n"
    '  fetch("https://example.invalid");\n'
    "  return (a as { b: string }).b + [a][0]!;\n"
    "}\n"
)

# path -> expected rules (bare name = error, "name:info" = info). Files not listed must report nothing.
FIXTURES: dict[str, tuple[str, set[str]]] = {
    # types
    "backend/src/hub/any.ts": ("export function f(a: any): unknown {\n  return a;\n}\n", {"noExplicitAny"}),
    "backend/src/hub/ignore.ts": ("// @ts-ignore\nexport const a: number = 1;\n", {"noTsIgnore"}),
    "backend/src/hub/let.ts": ("export function f(): number {\n  let x;\n  x = 1;\n  x = 2;\n  return x;\n}\n", {"noImplicitAnyLet", "noEvolvingTypes"}),
    "backend/src/hub/bang.ts": ("export const f = (a: number[]): number => a[0]!;\n", {"noNonNullAssertion"}),
    "backend/src/hub/cast.ts": ("export const f = (a: unknown): string => a as string;\n", {"noUnsafeTypeAssertion"}),
    "desktop/src/renderer/src/cast.ts": ("export const f = (a: unknown): string => a as string;\n", {"noUnsafeTypeAssertion:info"}),
    "backend/test/bang.test.ts": ('import { expect, test } from "bun:test";\ntest("x", () => {\n  expect([1][0]!).toBe(1);\n});\n', set()),
    # naming
    "backend/src/hub/Bad_Name.ts": ("export const a = 1;\n", {"useFilenamingConvention"}),
    "backend/src/hub/naming.ts": ("export const my_value = 1;\n", {"useNamingConvention"}),
    "backend/src/hub/wire.ts": ('export const MAX_ROWS = 10;\nexport type Wire = { session_id: string; sessionId: string };\nexport const msg: Wire = { session_id: "s", sessionId: "s" };\n', set()),
    "desktop/src/renderer/src/sidebar/session-row.tsx": ("export function SessionRow(): null {\n  return null;\n}\n", {"useFilenamingConvention"}),
    "desktop/src/renderer/src/sidebar/SessionRow.tsx": ("export function SessionRow(): null {\n  return null;\n}\n", set()),
    "desktop/src/renderer/src/main.tsx": ("export const root = 1;\n", set()),
    # complexity
    "backend/src/hub/nesting.ts": (nested(5, "deep"), {"noExcessiveNestedBlocks"}),
    "backend/src/hub/nesting-ok.ts": (nested(4, "deep"), set()),
    "backend/src/hub/cognitive.ts": (complex_fn("tangled"), {"noExcessiveCognitiveComplexity"}),
    "backend/src/hub/long.ts": (lines_fn("long", 80), {"noExcessiveLinesPerFunction"}),
    "backend/src/hub/long-ok.ts": (lines_fn("long", 77), set()),
    "desktop/src/renderer/src/LongView.tsx": (lines_fn("long", 100), set()),
    "desktop/src/renderer/src/LongerView.tsx": (lines_fn("long", 120), {"noExcessiveLinesPerFunction"}),
    "backend/test/long.test.ts": ('import { expect, test } from "bun:test";\n' + lines_fn("long", 120) + 'test("x", () => {\n  expect(long()).toBeGreaterThan(0);\n});\n', set()),
    "backend/src/hub/params.ts": ("export const f = (a: number, b: number, c: number, d: number, e: number, g: number): number => a + b + c + d + e + g;\n", {"useMaxParams"}),
    # dead code
    "backend/src/hub/unused.ts": ('import { join } from "node:path";\nexport function f(a: number, b: number): number {\n  const c = 1;\n  return a;\n}\n', {"noUnusedImports", "noUnusedVariables", "noUnusedFunctionParameters"}),
    # dependencies
    "backend/src/hub/undeclared.ts": ('import pad from "left-pad";\nexport const p = pad;\n', {"noUndeclaredDependencies"}),
    "backend/src/hub/declared.ts": ('import { z } from "zod";\nexport const s = z.string();\n', set()),
    # configuration and output
    "backend/src/hub/env.ts": ("export const home = process.env.HOME;\n", {"noProcessEnv"}),
    "backend/src/shared/env.ts": ("export const home = process.env.HOME;\n", set()),
    "backend/src/hub/console.ts": ('export function f(): void {\n  console.log("x");\n}\n', {"noConsole"}),
    "scripts/tool.ts": ('console.log("x");\n', set()),
    "backend/src/hub/empty.ts": ("export function f(g: () => void): void {\n  try {\n    g();\n  } catch {}\n}\n", {"noEmptyBlockStatements"}),
    # async
    "backend/src/hub/floating.ts": ("async function g(): Promise<number> {\n  return 1;\n}\nexport function f(): void {\n  g();\n}\n", {"noFloatingPromises"}),
    # A stale build must not supply types to the scanner, even through a resolved import.
    "abp/packages/probe/dist/index.js": ("export async function run() { return 1; }\n", set()),
    "scripts/stale.ts": ('import { run } from "../abp/packages/probe/dist/index.js";\nrun();\n', set()),
    "backend/src/hub/misused.ts": ("export function f(xs: number[]): void {\n  xs.forEach(async (x) => {\n    await Promise.resolve(x);\n  });\n}\n", {"noMisusedPromises"}),
    "backend/src/hub/fetch.ts": ('export async function f(): Promise<Response> {\n  return await fetch("https://example.invalid");\n}\n', {"noRestrictedGlobals"}),
    "backend/src/platform/http.ts": ('export async function f(): Promise<Response> {\n  return await fetch("https://example.invalid");\n}\n', set()),
    # cycles
    "backend/src/hub/cycle-a.ts": ('import { b } from "./cycle-b.js";\nexport const a = (): number => b() + 1;\n', {"noImportCycles"}),
    "backend/src/hub/cycle-b.ts": ('import { a } from "./cycle-a.js";\nexport const b = (): number => a() - 1;\n', {"noImportCycles"}),
    # components
    "desktop/src/renderer/src/detail/Card.tsx": ('import { sessions } from "@design/fixtures/sessions";\nexport const n = sessions.length;\n', {"noRestrictedImports"}),
    "desktop/src/renderer/src/detail/Node.tsx": ('import { join } from "node:path";\nexport const p = join("a", "b");\n', {"noRestrictedImports"}),
    "desktop/src/renderer/src/detail/Wire.tsx": ('import { ClientEngine } from "@agent-bridge/client";\nexport const c = ClientEngine;\n', {"noRestrictedImports"}),
    "desktop/src/renderer/src/detail/Store.tsx": ('export function save(): void {\n  localStorage.setItem("a", "b");\n}\n', {"noRestrictedGlobals"}),
    "desktop/src/renderer/src/detail/Socket.tsx": ('export const open = (): WebSocket => new WebSocket("wss://example.invalid");\n', {"noRestrictedGlobals"}),
    "desktop/src/renderer/src/detail/Base.tsx": ('import { Button } from "@base-ui/react/button";\nexport const b = Button;\n', {"noRestrictedImports"}),
    "desktop/src/renderer/src/platform/ipc.ts": ('import { ipcRenderer } from "electron";\nexport const i = ipcRenderer;\n', {"noRestrictedImports"}),
    "desktop/src/renderer/src/dev/Gallery.tsx": ('import { sessions } from "@design/fixtures/sessions";\nexport const n = sessions.length;\n', set()),
    "desktop/src/renderer/src/ui/Button.tsx": ('import { Button as Base } from "@base-ui/react/button";\nexport const Button = Base;\n', set()),
    "desktop/src/renderer/src/store.ts": ('export const load = (): string | null => localStorage.getItem("a");\n', set()),
    # tests
    "backend/test/focused.test.ts": ('import { expect, test } from "bun:test";\ntest.only("x", () => {\n  expect(1).toBe(1);\n});\n', {"noFocusedTests"}),
    "backend/test/skipped.test.ts": ('import { expect, test } from "bun:test";\ntest.skip("x", () => {\n  expect(1).toBe(1);\n});\n', {"noSkippedTests"}),
    "backend/test/no-expect.test.ts": ('import { test } from "bun:test";\ntest("x", () => {\n  const a = 1 + 1;\n  if (a !== 2) throw new Error("math");\n});\n', {"useExpect"}),
    # the same bad code in abp/: compared against a run without overrides
    "abp/packages/probe/src/Bad_Name.ts": (BAD_CODE, set()),
    "abp/packages/probe/test/focused.test.ts": ('import { test } from "bun:test";\ntest.only("x", () => {});\n', set()),
    "backend/src/hub/bad.ts": (BAD_CODE, {"noTsIgnore", "noExplicitAny", "noConsole", "noProcessEnv", "noRestrictedGlobals", "noFloatingPromises", "noUnsafeTypeAssertion", "noNonNullAssertion"}),
}

MANIFESTS = {
    "package.json": {"name": "probe", "private": True, "workspaces": ["backend", "desktop", "abp/packages/*"]},
    "backend/package.json": {"name": "@probe/backend", "private": True, "type": "module", "dependencies": {"zod": "^4.0.0"}},
    "desktop/package.json": {"name": "@probe/desktop", "private": True, "type": "module"},
    "abp/packages/probe/package.json": {"name": "@probe/abp", "private": True, "type": "module"},
}


def write_tree(tmp: Path, files: dict[str, str]) -> None:
    for relpath, content in files.items():
        f = tmp / relpath
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text(content, encoding="utf-8")


def self_test() -> bool:
    ok = True

    def report(name: str, passed: bool, detail: str = "") -> None:
        nonlocal ok
        print(f"{'PASS' if passed else 'FAIL'} {name}" + ("" if passed else f" ({detail})"))
        ok = ok and passed

    good = {"overrides": [{"includes": ["backend/**"], "linter": {"rules": {"suspicious": {"noExplicitAny": "error"}}}}]}
    report("L-clean", check_config(good) == [], str(check_config(good)))
    for name, override, rule in [
        ("L1-everywhere", {"includes": ["**/*.test.ts"]}, "L1"),
        ("L1-abp", {"includes": ["abp/packages/**"]}, "L1"),
        ("L2-warn", {"includes": ["backend/**"], "linter": {"rules": {"style": {"noProcessEnv": "warn"}}}}, "L2"),
        ("L2-info-unlisted", {"includes": ["desktop/**"], "linter": {"rules": {"style": {"noProcessEnv": {"level": "info"}}}}}, "L2"),
    ]:
        errors = check_config({"overrides": [override]})
        report(name, len(errors) == 1 and f" {rule} " in errors[0], str(errors))
    info_ok = {"overrides": [{"includes": ["desktop/src/**"], "linter": {"rules": {"nursery": {"noUnsafeTypeAssertion": "info"}}}}]}
    report("L2-info-listed", check_config(info_ok) == [], str(check_config(info_ok)))

    config = load_config(ROOT / "biome.jsonc")
    config.pop("$schema", None)
    config["vcs"] = {"enabled": False}
    with tempfile.TemporaryDirectory() as td:
        tmp = Path(td)
        write_tree(tmp, {path: json.dumps(m) for path, m in MANIFESTS.items()})
        write_tree(tmp, {path: content for path, (content, _) in FIXTURES.items()})
        found = run_biome(tmp, config)
        without = run_biome(tmp, {k: v for k, v in config.items() if k != "overrides"})
    for path, (_, expected) in FIXTURES.items():
        if path.startswith("abp/"):
            report(f"abp-unchanged {path}", found.get(path, set()) == without.get(path, set()), f"with overrides={sorted(found.get(path, set()))}, without={sorted(without.get(path, set()))}")
        else:
            got = found.get(path, set())
            report(path, got == expected, f"expect={sorted(expected)}, got={sorted(got)}")
    stray = sorted(set(found) - set(FIXTURES))
    report("no-diagnostics-elsewhere", not stray, str(stray))
    return ok


def main() -> None:
    parser = argparse.ArgumentParser(description="check of Cove's Biome rule configuration")
    parser.add_argument("--self-test", action="store_true", help="run the built-in positive/negative self-tests (runs Biome)")
    args = parser.parse_args()
    if args.self_test:
        sys.exit(0 if self_test() else 1)
    errors = check_config(load_config(ROOT / "biome.jsonc"))
    for line in errors:
        print(line)
    if errors:
        print(f"\ncheck-biome: {len(errors)} error")
        sys.exit(1)
    print("check-biome: ok")


if __name__ == "__main__":
    main()
