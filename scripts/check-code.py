#!/usr/bin/env python3
"""Cove coding-convention check (rule descriptions in docs/architecture/conventions.md).

Rules:
  C1  File length: product code (backend/, desktop/, apple/) source files at most 500 lines, test files at most 800 lines;
      generated files registered in scripts/generated.json don't count (check-generated.py checks registration and freshness).
  C2  Backend layering: under backend/src, hub/, node/, cli/, ops/, shared/ and platform/ may only reference allowed layers,
      and layered directories may not reference the M0 skeleton files at the top of backend/src; Bun-specific interfaces
      (`Bun.`, `bun` / `bun:*` modules) are only allowed in platform/.
  C3  Special cases: product code doesn't compare, switch, prefix/suffix, test array or set membership or regex-match on
      agent names, model names or hardcoded version numbers, and doesn't pass hardcoded version numbers to comparison
      functions; dictionaries that look data up by name (icons, display names) don't count.
      When there is truly no way around it, mark the end of the line `check-code: allow-agent-name <reason>`.
  C4  Fixed waits and the real clock: test files, Python tests and design/checks/, CI workflows and git hooks don't use
      sleep, setTimeout, setInterval, waitForTimeout, Task.sleep and the like to wait or trigger for a fixed duration;
      tests don't read the real clock (Date.now, argument-less new Date(), performance.now, Swift's argument-less Date(),
      Date.now) but use an injected fake clock. When waiting is truly unavoidable, mark the end of the line
      `check-code: allow-wait <reason>`.
  C5  Bypassing type checks: no `@ts-nocheck`, `as unknown as` or `JSON.parse(...) as` (parse with zod); source code has
      no `@ts-expect-error`, and tests must give a reason when using one; `biome-ignore` reasons are at least 4 characters
      long, and the whole-file `biome-ignore-all` is not used; Swift's `@unchecked Sendable` explains in a comment on the
      same or previous line why it is thread-safe.
  C6  To-dos: product code only writes `TODO(<scope>): <what to do>` (the scope is a milestone or module, such as `m1`,
      `store`), with no scope-less TODO and no FIXME, HACK or XXX.
  C7  Dependency allowlist: dependencies in the root, backend/ and desktop/ package.json files and in apple/Package.swift
      and apple/project.yml (the xcodegen config for the App target) must be registered in scripts/allowed-deps.json as
      "runtime / dev" (recorded in docs/decisions.md first, then registered). Every entry must match a dependency.
  C8  Config is read only in config modules: TS `import.meta.env`, `Bun.env` and Swift `ProcessInfo...environment`,
      `UserDefaults` may appear only in files registered in CONFIG_MODULES (`process.env` is checked by Biome's noProcessEnv).
  C9  Don't drop promises: TS doesn't write `void <expression>`; promises that aren't awaited go to runDetached
      (backend/src/shared/detached.ts), and the desktop uses the same wrapper; `void` in type position doesn't count.
  C10 Swift file names: PascalCase, extensions may be written `Type+Purpose.swift` (except `Package.swift`).
  C11 Mobile views only display: apple/App doesn't import AgentBridgeKit and doesn't use URLSession, FileManager or the
      keychain (SecItem*); these go into CoveKit.
  C12 Swift doesn't output with print, debugPrint, dump or NSLog: use os Logger (except in tests).
  C13 CoveKit and its tests use localization APIs available on Linux and explicitly import Observation.
  C14 The hub's SQL names its columns, never `select *`, `<table>.*` or `returning *`: a migration adds columns while a hub
      runs, and a cached statement whose columns change fails inside a transaction.
  C0  Exception markers: the name in `check-code: allow-<name> <reason>` must be registered and the reason must not be
      empty; markers without a reason don't count.

Baseline (scripts/check-code-baseline.json): when a new rule is introduced, existing hits are recorded by
"rule → file → count", and counts may only go down: a file with more hits than the baseline still errors; fewer than the
baseline also errors, prompting a smaller baseline; entries for files that no longer exist must be removed.

Usage:
  python3 scripts/check-code.py               check the current repository
  python3 scripts/check-code.py --root <dir>  check another code tree (e.g. read-only scan of another branch); doesn't read the baseline
  python3 scripts/check-code.py --self-test   run the built-in positive/negative self-tests

Any error exits with code 1. abp/ has its own checks (bun run abp:check), not run here.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BASELINE = ROOT / "scripts/check-code-baseline.json"
ALLOWED_DEPS = "scripts/allowed-deps.json"

SKIP_DIRS = {".git", "node_modules", "dist", "out", ".build", ".swiftpm", "DerivedData", "__pycache__", ".vite"}
CODE_SUFFIXES = {".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".swift"}
TS_JS_SUFFIXES = CODE_SUFFIXES - {".swift"}
PRODUCT_ROOTS = ("backend", "desktop", "apple")

MAX_SOURCE_LINES = 500
MAX_TEST_LINES = 800

# C2: which layers each backend layer may import (itself included).
LAYERS: dict[str, set[str]] = {
    "ops": {"ops", "shared"},
    "shared": {"shared"},
    "platform": {"platform", "shared"},
    "hub": {"hub", "ops", "shared", "platform"},
    "node": {"node", "ops", "shared", "platform"},
    "cli": {"cli", "ops", "shared", "platform"},
}
# The `cove` entry file at the top of backend/src: it starts every role, so it may use Bun directly.
ENTRY_BACKEND_FILES = {"cli.ts"}

IMPORT_RE = re.compile(r"""(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)["']([^"']+)["']""")
BUN_API_RE = re.compile(r"\bBun\.[A-Za-z_]")
BUN_MODULE_RE = re.compile(r"""["'](?:bun|bun:[a-z]+)["']""")

AGENT_NAMES = r"claude(?:[\s_-]?code)?|codex|agy|shell|gemini|gpt[\w.-]*|opus|sonnet|haiku"
QUOTED_AGENT = rf"""["'`](?:{AGENT_NAMES})["'`]"""
VERSION = r"""["'`]v?\d+\.\d+(?:\.\d+)*["'`]"""
SPECIAL_CASE_RES = [
    re.compile(rf"""(?:===?|!==?)\s*["'`](?:{AGENT_NAMES})["'`]""", re.I),
    re.compile(rf"""["'`](?:{AGENT_NAMES})["'`]\s*(?:===?|!==?)""", re.I),
    re.compile(rf"""\bcase\s+\.?["'`]?(?:{AGENT_NAMES})["'`]?\s*[:,]""", re.I),
    re.compile(rf"""\.(?:includes|startsWith|endsWith|contains|hasPrefix|hasSuffix)\(\s*["'`](?:{AGENT_NAMES})""", re.I),
    re.compile(r"""(?:===?|!==?|<=|>=|<|>)\s*["'`]\d+\.\d+(?:\.\d+)+["'`]"""),
    # ["claude", "codex"].includes(a), new Set(["shell"]).has(a), ["codex"].contains(a) in Swift
    re.compile(rf"""\[[^\[\]]*{QUOTED_AGENT}[^\[\]]*\]\s*\)?\s*\.(?:includes|indexOf|has|contains|some)\(""", re.I),
    # /claude/i.test(a), a.match(/^gpt-/), a.replace(/opus/, ...)
    re.compile(rf"""/[^/\n]*(?:{AGENT_NAMES})[^/\n]*/[a-z]*\.(?:test|exec)\(""", re.I),
    re.compile(rf"""\.(?:match|matchAll|search|replace|replaceAll|split)\(\s*/[^/\n]*(?:{AGENT_NAMES})""", re.I),
    # semver.gte(v, "2.1.0"), compareVersions(v, "1.4"), v.compare("2.0", options: .numeric)
    re.compile(rf"""\b(?:gte|gt|lte|lt|eq|satisfies|compare(?:Versions?)?)\s*\([^()]*{VERSION}""", re.I),
]

WAIT_CODE_RES = [
    re.compile(r"\bsetTimeout\s*\("),
    re.compile(r"\bsetInterval\s*\("),
    re.compile(r"\bBun\.sleep(?:Sync)?\s*\("),
    re.compile(r"(?<![.\w])sleep\s*\("),
    re.compile(r"\bwaitForTimeout\s*\("),
    re.compile(r"\bwait_for_timeout\s*\("),
    re.compile(r"\bTask\.sleep\b"),
    re.compile(r"\b(?:time|asyncio)\.sleep\s*\("),
    re.compile(r"\busleep\s*\("),
]
WAIT_SHELL_RE = re.compile(r"(?:^|[\s;&|(])sleep\s+\d")
REAL_CLOCK_RES = [
    re.compile(r"\bDate\.now\b"),
    re.compile(r"\bnew\s+Date\s*\(\s*\)"),
    re.compile(r"\bperformance\.now\s*\("),
]
REAL_CLOCK_SWIFT_RES = [re.compile(r"(?<![\w.])Date\(\s*\)"), re.compile(r"(?<![\w.])Date\.now\b")]
# Python that drives a browser or runs as a test: the design regression scripts and test_*.py files.
PYTHON_TEST_DIRS = ("design/checks",)

# C5: ways around the type checker.
TS_NOCHECK_RE = re.compile(r"@ts-nocheck\b")
TS_EXPECT_RE = re.compile(r"@ts-expect-error\b(.*)")
DOUBLE_CAST_RE = re.compile(r"\bas\s+unknown\s+as\b")
JSON_CAST_RE = re.compile(r"\bJSON\.parse\((?:[^()]|\([^()]*\))*\)\s*\)?\s+as\s+(?!const\b)")
BIOME_IGNORE_RE = re.compile(r"biome-ignore(-all|-start|-end)?\b[^:\n]*(?::(.*))?")
UNCHECKED_SENDABLE_RE = re.compile(r"@unchecked\s+Sendable")

# C6: to-do notes.
TODO_ANY_RE = re.compile(r"\b(TODO|FIXME|HACK|XXX)\b")
TODO_OK_RE = re.compile(r"\bTODO\([a-z0-9][a-z0-9-]*\): \S")

# C7: dependency allowlist.
NPM_RUNTIME_KEYS = ("dependencies", "optionalDependencies", "peerDependencies")
SWIFT_PACKAGE_RE = re.compile(r'\.package\(\s*(?:name:\s*"[^"]*",\s*)?(?:url|path):\s*"([^"]+)"')
# xcodegen `packages:` entries from a URL (the package's own `path: .` is not a dependency).
XCODEGEN_PACKAGE_RE = re.compile(r'^\s+url:\s*"?([^"\s#]+)')
SWIFT_MANIFESTS = ("apple/Package.swift", "apple/project.yml")

# C8: the one module per process that reads environment and stored settings.
CONFIG_MODULES = {
    "backend/src/shared/env.ts",
    "desktop/src/main/config.ts",
    "desktop/src/renderer/src/config.ts",
    "apple/Sources/CoveKit/Config.swift",
}
CONFIG_TS_RE = re.compile(r"\bimport\.meta\.env\b|\bBun\.env\b")
CONFIG_SWIFT_RE = re.compile(r"\bProcessInfo\b[\w.]*\.environment\b|\bUserDefaults\b|@AppStorage\b")

# C9: the `void` operator (not the type): `void` followed by an expression.
VOID_OPERATOR_RE = re.compile(r"(?<![\w.$])void\s+(?=[\w$(\[!`'\"])(?!(?:[,;)>|&=\]}]))")

# C10: Swift file names.
SWIFT_FILENAME_RE = re.compile(r"^[A-Z][A-Za-z0-9]*(?:\+[A-Z][A-Za-z0-9]*)?\.swift$")

# C11: what the SwiftUI app layer (apple/App) leaves to CoveKit.
APP_BANNED = [
    (re.compile(r"^\s*(?:@\w+\s+)*import\s+AgentBridgeKit\b"), "the view layer doesn't use ABP directly: go through CoveKit"),
    (re.compile(r"\bURLSession\b"), "network requests go into CoveKit"),
    (re.compile(r"\bFileManager\b"), "file I/O goes into CoveKit"),
    (re.compile(r"\bSecItem\w*"), "the keychain goes into CoveKit"),
]

# C12: console output in Swift product code.
SWIFT_PRINT_RE = re.compile(r"(?<![\w.])(?:print|debugPrint|dump|NSLog)\s*\(")

# C13: Foundation localization and Observation must compile on both platforms.
SWIFT_APPLE_LOCALIZATION_RE = re.compile(r"(?:\b(?:String|AttributedString)|\.\s*init)\s*\(\s*localized\s*:|\bLocalizedStringResource\b")
SWIFT_OBSERVATION_USE_RE = re.compile(r"@\s*(?:Observation\s*\.\s*)?(?:Observable|ObservationIgnored)\b|\bwithObservationTracking\b")
SWIFT_OBSERVATION_IMPORT_RE = re.compile(r"^[ \t]*(?:@\w+[ \t]+)*import[ \t]+Observation\b", re.M)

# C0: every exception marker and the rule it silences. A marker needs a reason of at least MIN_REASON characters.
MARKERS = {"allow-agent-name": "C3", "allow-wait": "C4"}
MARKER_RE = re.compile(r"check-code:\s*(\S*)(.*)")
MIN_REASON = 4


class Report:
    def __init__(self) -> None:
        self.items: list[tuple[str, str, str]] = []  # (rule, location, message)

    def error(self, rule: str, location: str, msg: str) -> None:
        self.items.append((rule, location, msg))

    @property
    def errors(self) -> list[str]:
        return [f"{loc}: error {rule} {msg}" for rule, loc, msg in self.items]


def marker_reason(line: str, name: str) -> bool:
    """True when the line carries `check-code: <name> <reason>` with a real reason."""
    m = MARKER_RE.search(line)
    return bool(m) and m.group(1) == name and len(clean_reason(m.group(2))) >= MIN_REASON


def clean_reason(text: str) -> str:
    return re.sub(r"(\*/|-->|[#/*\s])+$", "", text).strip()


def walk(base: Path):
    if not base.exists():
        return
    for path in sorted(base.rglob("*")):
        if any(part in SKIP_DIRS for part in path.relative_to(base).parts):
            continue
        if path.is_file():
            yield path


def rel(root: Path, path: Path) -> str:
    return path.relative_to(root).as_posix()


def is_test_file(relpath: str) -> bool:
    name = relpath.rsplit("/", 1)[-1]
    parts = relpath.split("/")
    return any(p in {"test", "tests", "Tests", "__tests__"} for p in parts[:-1]) or bool(re.search(r"\.(test|spec)\.[cm]?[jt]sx?$", name)) or name.endswith("Tests.swift")


def generated_outputs(root: Path) -> set[str]:
    """Registered output files; an output ending in `/` is a directory and stands for every file under it."""
    path = root / "scripts/generated.json"
    if not path.is_file():
        return set()
    outs = [out for entry in json.loads(path.read_text(encoding="utf-8")).get("generators", []) for out in entry.get("outputs", [])]
    files = {out for out in outs if not out.endswith("/")}
    for out in outs:
        if out.endswith("/") and (root / out).is_dir():
            files |= {p.relative_to(root).as_posix() for p in (root / out).rglob("*") if p.is_file()}
    return files


def strip_line_comment(line: str, suffix: str) -> str:
    """Drop a trailing `// ...` comment, ignoring `//` inside string literals (so `"https://..."` stays code)."""
    quote = ""
    i = 0
    while i < len(line):
        ch = line[i]
        if quote:
            if ch == "\\":
                i += 2
                continue
            if ch == quote:
                quote = ""
        elif ch in "\"'`":
            quote = ch
        elif line.startswith("//", i):
            return line[:i]
        i += 1
    return line


# Rules a third-party bundle copied verbatim (an output its generator entry lists under "vendored") is not held to:
# its own TODO/XXX comments (C6) and `void 0` (C9) are the upstream's minified code, not ours, and C9's line scan
# can't finish on a multi-megabyte line. Every other rule still reads it, and generated code of our own reads all.
VENDORED_SKIPS = {"C6", "C9"}


def vendored_outputs(root: Path) -> set[str]:
    path = root / "scripts/generated.json"
    if not path.is_file():
        return set()
    return {out for entry in json.loads(path.read_text(encoding="utf-8")).get("generators", []) for out in entry.get("vendored", [])}


def product_files(root: Path, rule: str | None = None):
    """Product code; for a rule in VENDORED_SKIPS, without the registered third-party bundles."""
    skipped = vendored_outputs(root) if rule in VENDORED_SKIPS else set()
    for top in PRODUCT_ROOTS:
        for path in walk(root / top):
            if path.suffix in CODE_SUFFIXES and rel(root, path) not in skipped:
                yield path


def check_lengths(root: Path, rep: Report) -> None:
    generated = generated_outputs(root)
    for path in product_files(root):
        r = rel(root, path)
        if r in generated:
            continue
        lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
        limit = MAX_TEST_LINES if is_test_file(r) else MAX_SOURCE_LINES
        if len(lines) > limit:
            rep.error("C1", r, f"{len(lines)} lines, over the limit of {limit}: split it up by responsibility")


def layer_of(root: Path, path: Path) -> str | None:
    src = root / "backend/src"
    try:
        parts = path.resolve().relative_to(src.resolve()).parts
    except ValueError:
        return None
    if len(parts) >= 2 and parts[0] in LAYERS:
        return parts[0]
    return "" if len(parts) == 1 else None


def check_backend_layers(root: Path, rep: Report) -> None:
    src = root / "backend/src"
    for path in walk(src):
        if path.suffix not in TS_JS_SUFFIXES:
            continue
        r = rel(root, path)
        here = layer_of(root, path)
        text = path.read_text(encoding="utf-8", errors="replace")
        entry = here == "" and path.name in ENTRY_BACKEND_FILES
        if here != "platform" and not entry:
            for n, line in enumerate(text.splitlines(), 1):
                code = strip_line_comment(line, path.suffix)
                if BUN_API_RE.search(code) or BUN_MODULE_RE.search(code):
                    rep.error("C2", f"{r}:{n}", "Bun-specific interfaces are only allowed in backend/src/platform/")
        if not here:
            continue
        for n, line in enumerate(text.splitlines(), 1):
            for spec in IMPORT_RE.findall(strip_line_comment(line, path.suffix)):
                if not spec.startswith("."):
                    continue
                target = (path.parent / spec).resolve()
                there = layer_of(root, target)
                if there is None:
                    continue
                if there == "":
                    rep.error("C2", f"{r}:{n}", f"{here}/ cannot reference skeleton files at the top of backend/src ({spec}): move it into the right layer first")
                elif there not in LAYERS[here]:
                    rep.error("C2", f"{r}:{n}", f"{here}/ cannot reference {there}/ ({spec}); allowed: {', '.join(sorted(LAYERS[here]))}")


def check_special_cases(root: Path, rep: Report) -> None:
    for path in product_files(root):
        r = rel(root, path)
        if is_test_file(r):
            continue
        for n, line in enumerate(path.read_text(encoding="utf-8", errors="replace").splitlines(), 1):
            if marker_reason(line, "allow-agent-name"):
                continue
            code = strip_line_comment(line, path.suffix)
            if any(rx.search(code) for rx in SPECIAL_CASE_RES):
                rep.error("C3", f"{r}:{n}", "special case by agent name, model name or version number: make it a capability or data; if unavoidable, mark `check-code: allow-agent-name <reason>`")


def python_test_files(root: Path):
    for top in PYTHON_TEST_DIRS:
        yield from (p for p in walk(root / top) if p.suffix == ".py")
    for top in PRODUCT_ROOTS:
        yield from (p for p in walk(root / top) if p.suffix == ".py" and (p.name.startswith("test_") or p.name.endswith("_test.py")))


def strip_python_comment(line: str) -> str:
    code = strip_strings(line)
    return code.split("#", 1)[0]


def check_fixed_waits(root: Path, rep: Report) -> None:
    for path in product_files(root):
        r = rel(root, path)
        if not is_test_file(r):
            continue
        clocks = REAL_CLOCK_SWIFT_RES if path.suffix == ".swift" else REAL_CLOCK_RES
        for n, line in enumerate(path.read_text(encoding="utf-8", errors="replace").splitlines(), 1):
            if marker_reason(line, "allow-wait"):
                continue
            code = strip_line_comment(line, path.suffix)
            if any(rx.search(code) for rx in WAIT_CODE_RES):
                rep.error("C4", f"{r}:{n}", "fixed-duration wait in a test: wait for an event or condition, or use a fake clock; if unavoidable, mark `check-code: allow-wait <reason>`")
            if any(rx.search(strip_strings(code)) for rx in clocks):
                rep.error("C4", f"{r}:{n}", "test reads the real clock: use an injected fake clock or a fixed instant")
    for path in python_test_files(root):
        r = rel(root, path)
        for n, line in enumerate(path.read_text(encoding="utf-8", errors="replace").splitlines(), 1):
            if marker_reason(line, "allow-wait"):
                continue
            if any(rx.search(strip_python_comment(line)) for rx in WAIT_CODE_RES):
                rep.error("C4", f"{r}:{n}", "fixed-duration wait: wait for an element or condition instead (wait_for_selector, wait_for_function); if unavoidable, mark `check-code: allow-wait <reason>`")
    ci_files = [p for p in walk(root / ".github/workflows") if p.suffix in {".yml", ".yaml"}] + list(walk(root / ".githooks"))
    for path in ci_files:
        r = rel(root, path)
        for n, line in enumerate(path.read_text(encoding="utf-8", errors="replace").splitlines(), 1):
            if marker_reason(line, "allow-wait") or line.lstrip().startswith("#"):
                continue
            if WAIT_SHELL_RE.search(line):
                rep.error("C4", f"{r}:{n}", "fixed-duration wait in CI: wait for a condition instead; if unavoidable, mark `check-code: allow-wait <reason>`")


def check_type_escapes(root: Path, rep: Report) -> None:
    for path in product_files(root):
        r = rel(root, path)
        test = is_test_file(r)
        lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
        for n, line in enumerate(lines, 1):
            if path.suffix == ".swift":
                if UNCHECKED_SENDABLE_RE.search(strip_line_comment(line, path.suffix)):
                    same_line = len(clean_reason(line.partition("//")[2])) >= MIN_REASON
                    above = n > 1 and lines[n - 2].lstrip().startswith("//") and len(clean_reason(lines[n - 2].lstrip()[2:])) >= MIN_REASON
                    if not (same_line or above):
                        rep.error("C5", f"{r}:{n}", "`@unchecked Sendable` needs a comment on the same or previous line explaining why it is thread-safe")
                continue
            code = strip_line_comment(line, path.suffix)
            if TS_NOCHECK_RE.search(line):
                rep.error("C5", f"{r}:{n}", "no `@ts-nocheck`")
            expect = TS_EXPECT_RE.search(line)
            if expect and not test:
                rep.error("C5", f"{r}:{n}", "source code must not use `@ts-expect-error`: sort out the types, or parse at the boundary with zod")
            elif expect and len(clean_reason(expect.group(1))) < MIN_REASON:
                rep.error("C5", f"{r}:{n}", "`@ts-expect-error` in a test needs a reason (e.g. deliberately passing the wrong type)")
            if DOUBLE_CAST_RE.search(code):
                rep.error("C5", f"{r}:{n}", "no `as unknown as`: parse with zod or use a type guard")
            if JSON_CAST_RE.search(code):
                rep.error("C5", f"{r}:{n}", "don't assert the type of a `JSON.parse` result directly: parse with a zod schema")
            ignore = BIOME_IGNORE_RE.search(line)
            if ignore and ignore.group(1) == "-all":
                rep.error("C5", f"{r}:{n}", "no whole-file `biome-ignore-all`: mark only the offending line")
            elif ignore and ignore.group(1) != "-end" and len(clean_reason(ignore.group(2) or "")) < MIN_REASON:
                rep.error("C5", f"{r}:{n}", "`biome-ignore` needs a clear reason: `// biome-ignore lint/<group>/<rule>: <reason>`")


def check_todos(root: Path, rep: Report) -> None:
    for path in product_files(root, "C6"):
        r = rel(root, path)
        for n, line in enumerate(path.read_text(encoding="utf-8", errors="replace").splitlines(), 1):
            for m in TODO_ANY_RE.finditer(line):
                if m.group(1) == "TODO" and TODO_OK_RE.match(line, m.start()):
                    continue
                rep.error("C6", f"{r}:{n}", f"`{m.group(1)}` is written as `TODO(<scope>): <what to do>` (the scope is a milestone or module); no FIXME, HACK or XXX")


def dep_matches(name: str, pattern: str) -> bool:
    return name == pattern or (pattern.endswith("/*") and name.startswith(pattern[:-1]))


def check_unused_deps(manifest: str, allowed: dict[str, str], used: set[str], rep: Report) -> None:
    for name in sorted(allowed.keys() - used):
        rep.error("C7", ALLOWED_DEPS, f"{manifest} does not use `{name}`. Remove the unused entry from the allowlist.")


def check_dependencies(root: Path, rep: Report) -> None:
    allow_path = root / ALLOWED_DEPS
    if not allow_path.is_file():
        rep.error("C7", ALLOWED_DEPS, "the dependency allowlist is missing")
        return
    allow = json.loads(allow_path.read_text(encoding="utf-8"))
    for manifest, kinds in allow.get("npm", {}).items():
        path = root / manifest
        if not path.is_file():
            rep.error("C7", ALLOWED_DEPS, f"{manifest} does not exist. Remove its allowlist entry.")
            continue
        pkg = json.loads(path.read_text(encoding="utf-8"))
        used = {"runtime": set(), "dev": set()}
        for key in (*NPM_RUNTIME_KEYS, "devDependencies"):
            kind = "dev" if key == "devDependencies" else "runtime"
            for name in pkg.get(key, {}):
                matches = {entry for entry in kinds.get(kind, {}) if dep_matches(name, entry)}
                used[kind].update(matches)
                if not matches:
                    rep.error("C7", f"{manifest}", f"`{name}` in {key} is not registered as a {'dev' if kind == 'dev' else 'runtime'} dependency: record it in docs/decisions.md first, then add it to {ALLOWED_DEPS}")
        for kind, entries in kinds.items():
            check_unused_deps(f"{manifest} ({kind})", entries, used.get(kind, set()), rep)
    for manifest, allowed in allow.get("swift", {}).items():
        path = root / manifest
        if not path.is_file():
            rep.error("C7", ALLOWED_DEPS, f"{manifest} does not exist. Remove its allowlist entry.")
            continue
        packages = set()
        pattern = XCODEGEN_PACKAGE_RE if manifest.endswith(".yml") else SWIFT_PACKAGE_RE
        for n, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
            for target in pattern.findall(line):
                name = target.rstrip("/").removesuffix(".git").rsplit("/", 1)[-1]
                packages.add(name)
                if name not in allowed:
                    rep.error("C7", f"{manifest}:{n}", f"Swift package `{name}` is not registered: record it in docs/decisions.md first, then add it to {ALLOWED_DEPS}")
        check_unused_deps(manifest, allowed, packages, rep)
    for manifest in ("package.json", "backend/package.json", "desktop/package.json"):
        if (root / manifest).is_file() and manifest not in allow.get("npm", {}):
            rep.error("C7", ALLOWED_DEPS, f"{manifest} has no matching allowlist entry")
    for manifest in SWIFT_MANIFESTS:
        if (root / manifest).is_file() and manifest not in allow.get("swift", {}):
            rep.error("C7", ALLOWED_DEPS, f"{manifest} has no matching allowlist entry")


def check_config_reads(root: Path, rep: Report) -> None:
    for path in product_files(root):
        r = rel(root, path)
        if r in CONFIG_MODULES or is_test_file(r):
            continue
        pattern = CONFIG_SWIFT_RE if path.suffix == ".swift" else CONFIG_TS_RE
        for n, line in enumerate(path.read_text(encoding="utf-8", errors="replace").splitlines(), 1):
            if pattern.search(strip_line_comment(line, path.suffix)):
                rep.error("C8", f"{r}:{n}", f"environment variables and stored settings are read only in config modules ({', '.join(sorted(CONFIG_MODULES))}); everywhere else gets them from there")


def strip_strings(code: str) -> str:
    return re.sub(r"""(["'`])(?:\\.|(?!\1).)*\1""", '""', code)


def check_void_promises(root: Path, rep: Report) -> None:
    for path in product_files(root, "C9"):
        if path.suffix not in TS_JS_SUFFIXES:
            continue
        r = rel(root, path)
        for n, line in enumerate(path.read_text(encoding="utf-8", errors="replace").splitlines(), 1):
            code = strip_strings(strip_line_comment(line, path.suffix))
            if VOID_OPERATOR_RE.search(code):
                rep.error("C9", f"{r}:{n}", "don't drop promises with `void <expression>`: hand them to runDetached and log failures")


SQL_NAME = r"(?:[\w\"]+|\$\{[^}]*\})\."
SQL_STAR_RE = re.compile(rf"(?i)\b(?:select|returning)\b\s*(?:(?:distinct(?:\s+on\s*\([^)]*\))?|all)\b\s*|distinct\s+on\s*\([^)]*\)\s*)?(?:{SQL_NAME})*\*|,\s*(?:{SQL_NAME})+\*|,\s*\*\s*(?=from\b|,)")


def check_named_columns(root: Path, rep: Report) -> None:
    for path in product_files(root):
        r = rel(root, path)
        if not r.startswith("backend/src/hub/") or path.suffix not in TS_JS_SUFFIXES or is_test_file(r):
            continue
        # A statement often spans lines, so comments are blanked and the whole text is read.
        text = "\n".join(strip_line_comment(line, path.suffix) for line in path.read_text(encoding="utf-8", errors="replace").splitlines())
        text = re.sub(r"/\*.*?\*/", lambda m: "\n" * m.group().count("\n"), text, flags=re.S)
        for m in SQL_STAR_RE.finditer(text):
            rep.error("C14", f"{r}:{text.count(chr(10), 0, m.end()) + 1}", "name the columns: a migration may add one while this hub runs, and the cached statement then fails inside a transaction")


def check_swift_filenames(root: Path, rep: Report) -> None:
    for path in walk(root / "apple"):
        if path.suffix == ".swift" and path.name != "Package.swift" and not SWIFT_FILENAME_RE.match(path.name):
            rep.error("C10", rel(root, path), "Swift file names use PascalCase (extensions are written `Type+Purpose.swift`)")


def check_app_layer(root: Path, rep: Report) -> None:
    for path in walk(root / "apple/App"):
        if path.suffix != ".swift":
            continue
        r = rel(root, path)
        for n, line in enumerate(path.read_text(encoding="utf-8", errors="replace").splitlines(), 1):
            code = strip_line_comment(line, path.suffix)
            for rx, why in APP_BANNED:
                if rx.search(code):
                    rep.error("C11", f"{r}:{n}", f"apple/App only displays: {why}")


def check_swift_print(root: Path, rep: Report) -> None:
    for path in walk(root / "apple"):
        r = rel(root, path)
        if path.suffix != ".swift" or is_test_file(r):
            continue
        for n, line in enumerate(path.read_text(encoding="utf-8", errors="replace").splitlines(), 1):
            if SWIFT_PRINT_RE.search(strip_strings(strip_line_comment(line, path.suffix))):
                rep.error("C12", f"{r}:{n}", "Swift doesn't use print / debugPrint / dump / NSLog: use os Logger")


def check_covekit_portability(root: Path, rep: Report) -> None:
    for directory in ("apple/Sources/CoveKit", "apple/Tests/CoveKitTests"):
        for path in walk(root / directory):
            if path.suffix != ".swift":
                continue
            code = "\n".join(
                strip_strings(strip_line_comment(line, path.suffix))
                for line in path.read_text(encoding="utf-8", errors="replace").splitlines()
            )
            r = rel(root, path)
            for match in SWIFT_APPLE_LOCALIZATION_RE.finditer(code):
                n = code.count("\n", 0, match.start()) + 1
                rep.error("C13", f"{r}:{n}", "CoveKit uses NSLocalizedString on Linux, not the initializer with localized: or LocalizedStringResource")
            if (match := SWIFT_OBSERVATION_USE_RE.search(code)) and not SWIFT_OBSERVATION_IMPORT_RE.search(code):
                n = code.count("\n", 0, match.start()) + 1
                rep.error("C13", f"{r}:{n}", "CoveKit must explicitly import Observation in the same file when using Observation")


def check_markers(root: Path, rep: Report) -> None:
    files = [*product_files(root), *python_test_files(root), *(p for p in walk(root / ".github/workflows") if p.suffix in {".yml", ".yaml"}), *walk(root / ".githooks")]
    for path in files:
        r = rel(root, path)
        for n, line in enumerate(path.read_text(encoding="utf-8", errors="replace").splitlines(), 1):
            m = MARKER_RE.search(line)
            if not m:
                continue
            if m.group(1) not in MARKERS:
                rep.error("C0", f"{r}:{n}", f"unknown exception marker `{m.group(1)}`; available: {', '.join(sorted(MARKERS))}")
            elif len(clean_reason(m.group(2))) < MIN_REASON:
                rep.error("C0", f"{r}:{n}", f"exception marker `{m.group(1)}` has no reason: write `check-code: {m.group(1)} <reason>`")


def load_baseline(path: Path) -> dict[str, dict[str, int]]:
    if not path.is_file():
        return {}
    return json.loads(path.read_text(encoding="utf-8")).get("counts", {})


def apply_baseline(root: Path, rep: Report, baseline: dict[str, dict[str, int]]) -> Report:
    """Drop errors a baseline still covers; report counts that grew, shrank or point at missing files."""
    counts: dict[tuple[str, str], int] = {}
    for rule, loc, _ in rep.items:
        key = (rule, loc.split(":", 1)[0])
        counts[key] = counts.get(key, 0) + 1
    out = Report()
    for rule, loc, msg in rep.items:
        allowed = baseline.get(rule, {}).get(loc.split(":", 1)[0], 0)
        if counts[(rule, loc.split(":", 1)[0])] > allowed:
            out.error(rule, loc, msg + ("" if allowed == 0 else f" (baseline {allowed} hits, now more)"))
    for rule, files in baseline.items():
        for path, allowed in files.items():
            now = counts.get((rule, path), 0)
            if not (root / path).exists():
                out.error("C0", "scripts/check-code-baseline.json", f"the baseline for {rule} points at a file that does not exist: {path}; delete this entry")
            elif now < allowed:
                out.error("C0", "scripts/check-code-baseline.json", f"{rule} in {path} went from {allowed} hits down to {now}: change the baseline to {now} (counts may only go down)")
    return out


def run_checks(root: Path) -> Report:
    rep = Report()
    check_markers(root, rep)
    check_lengths(root, rep)
    check_backend_layers(root, rep)
    check_special_cases(root, rep)
    check_fixed_waits(root, rep)
    check_type_escapes(root, rep)
    check_todos(root, rep)
    check_dependencies(root, rep)
    check_config_reads(root, rep)
    check_void_promises(root, rep)
    check_named_columns(root, rep)
    check_swift_filenames(root, rep)
    check_app_layer(root, rep)
    check_swift_print(root, rep)
    check_covekit_portability(root, rep)
    return rep


def build_minimal_repo(tmp: Path) -> None:
    files = {
        "backend/src/hub/index.ts": 'import { HOUR } from "../shared/constants.js";\nimport { op } from "../ops/send.js";\nexport const x = HOUR + op;\n',
        "backend/src/node/index.ts": 'import { serve } from "../platform/server.js";\nexport const y = serve;\n',
        "backend/src/platform/server.ts": "export const serve = Bun.serve;\n",
        "backend/src/shared/constants.ts": "export const HOUR = 3_600_000;\n",
        "backend/src/ops/send.ts": 'export const op = "send";\n',
        "backend/src/cli.ts": "export const s = Bun.serve;\n",
        "backend/test/hub.test.ts": 'import { expect, test } from "bun:test";\ntest("x", () => expect(1).toBe(1));\n',
        "desktop/src/renderer/src/caps.ts": 'export const hasPlan = (caps: string[]) => caps.includes("plan.mode@1");\n',
        "apple/Sources/CoveKit/Machine.swift": "struct Machine { let name: String }\n",
        "apple/Package.swift": 'let package = Package(dependencies: [\n    .package(path: "../abp/swift/AgentBridgeKit"),\n])\n',
        "package.json": json.dumps({"devDependencies": {"typescript": "^7"}}),
        "backend/package.json": json.dumps({"dependencies": {"@agent-bridge/bridge": "workspace:*", "zod": "^4"}, "devDependencies": {"@agent-bridge/conformance": "workspace:*"}}),
        "desktop/package.json": json.dumps({"dependencies": {"react": "^19"}, "devDependencies": {"electron": "^45"}}),
        "apple/project.yml": "packages:\n  MarkdownUI:\n    url: https://github.com/gonzalezreal/swift-markdown-ui\n",
        ALLOWED_DEPS: json.dumps(
            {
                "npm": {
                    "package.json": {"dev": {"typescript": "types"}},
                    "backend/package.json": {"runtime": {"@agent-bridge/*": "ABP", "zod": "schemas"}, "dev": {"@agent-bridge/*": "ABP"}},
                    "desktop/package.json": {"runtime": {"react": "ui"}, "dev": {"electron": "runtime"}},
                },
                "swift": {
                    "apple/Package.swift": {"AgentBridgeKit": "ABP"},
                    "apple/project.yml": {"swift-markdown-ui": "markdown"},
                },
            }
        ),
        ".github/workflows/ci.yml": "jobs:\n  t:\n    steps:\n      - run: bun test\n",
    }
    for relpath, content in files.items():
        p = tmp / relpath
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(content, encoding="utf-8")


def self_test() -> bool:
    ok = True

    def write(p: Path, relpath: str, content: str) -> None:
        f = p / relpath
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text(content, encoding="utf-8")

    def case(name: str, mutate, expect_rules: set[str], baseline: dict[str, dict[str, int]] | None = None) -> None:
        nonlocal ok
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            build_minimal_repo(tmp)
            mutate(tmp)
            rep = apply_baseline(tmp, run_checks(tmp), baseline or {})
            got = {line.split(" error ", 1)[1].split(" ", 1)[0] for line in rep.errors}
            passed = got == expect_rules
            print(f"{'PASS' if passed else 'FAIL'} {name}" + ("" if passed else f" (expect={sorted(expect_rules)}, got={sorted(got)}, errors={rep.errors})"))
            if not passed:
                ok = False

    case("baseline-clean", lambda _: None, set())
    case("C1-long-source", lambda p: write(p, "backend/src/hub/big.ts", "export const a = 1;\n" * 501), {"C1"})
    case("C1-long-test-ok", lambda p: write(p, "backend/test/big.test.ts", "// t\n" * 700), set())
    def registered_generated(p: Path) -> None:
        write(p, "desktop/src/gen.ts", "// @generated by gen-tokens.py\n" + "export const a = 1;\n" * 900)
        write(p, "scripts/generated.json", json.dumps({"generators": [{"name": "tokens", "outputs": ["desktop/src/gen.ts"]}]}))

    case("C1-registered-generated-ok", registered_generated, set())

    # Generated code of our own keeps every rule but C1; a registered third-party bundle skips only C6 and C9.
    def generated_entry(p: Path, outputs: list[str], vendored: list[str]) -> None:
        entry = {"name": "toy", "sources": ["scripts/gen.ts"], "generate": ["true"], "check": ["true"], "outputs": outputs}
        write(p, "scripts/generated.json", json.dumps({"generators": [{**entry, **({"vendored": vendored} if vendored else {})}]}))

    def own_generated(p: Path) -> None:
        generated_entry(p, ["apple/Sources/CoveKit/Generated/Ops.swift", "desktop/src/gen.ts"], [])
        write(p, "apple/Sources/CoveKit/Generated/Ops.swift", "// @generated\n// TODO: cleanup\nlet x = UserDefaults.standard\n")
        write(p, "desktop/src/gen.ts", "// @generated\nexport function f() {\n  void g();\n}\n")

    case("generated-own-code-keeps-rules", own_generated, {"C6", "C8", "C9"})

    def vendored_bundle(p: Path) -> None:
        generated_entry(p, ["apple/App/FilePage/vendor.js"], ["apple/App/FilePage/vendor.js"])
        write(p, "apple/App/FilePage/vendor.js", "// @generated\n/* XXX upstream */ var a = void 0;\n")

    case("vendored-bundle-skips-c6-c9-only", vendored_bundle, set())

    def vendored_still_checked(p: Path) -> None:
        vendored_bundle(p)
        write(p, "apple/App/FilePage/vendor.js", "// @generated\nvar a = void 0; var e = import.meta.env;\n")

    case("vendored-bundle-keeps-other-rules", vendored_still_checked, {"C8"})

    def vendored_elsewhere(p: Path) -> None:
        vendored_bundle(p)
        write(p, "desktop/src/own.ts", "// XXX not ours to skip\nexport function f() {\n  void g();\n}\n")

    case("vendored-skip-is-per-file", vendored_elsewhere, {"C6", "C9"})
    case("C1-header-alone-not-exempt", lambda p: write(p, "desktop/src/gen.ts", "// generated by gen-tokens.py\n" + "export const a = 1;\n" * 900), {"C1"})
    case("C2-hub-imports-node", lambda p: write(p, "backend/src/hub/bad.ts", 'import { y } from "../node/index.js";\nexport const z = y;\n'), {"C2"})
    case("C2-shared-imports-hub", lambda p: write(p, "backend/src/shared/bad.ts", 'import { x } from "../hub/index.js";\nexport const z = x;\n'), {"C2"})
    case("C2-layer-imports-entry", lambda p: write(p, "backend/src/node/bad.ts", 'import { s } from "../cli.js";\nexport const z = s;\n'), {"C2"})
    case("C2-bun-outside-platform", lambda p: write(p, "backend/src/hub/bad.ts", "export const f = Bun.file;\n"), {"C2"})
    case("C2-bun-module-outside-platform", lambda p: write(p, "backend/src/node/bad.ts", 'import { $ } from "bun";\nexport const z = $;\n'), {"C2"})
    case("C3-agent-name-compare", lambda p: write(p, "backend/src/hub/bad.ts", 'export const f = (a: string) => a === "claude";\n'), {"C3"})
    case("C3-model-prefix", lambda p: write(p, "desktop/src/renderer/src/bad.ts", 'export const f = (m: string) => m.startsWith("opus");\n'), {"C3"})
    case("C3-version-compare", lambda p: write(p, "backend/src/node/bad.ts", 'export const f = (v: string) => v >= "2.1.0";\n'), {"C3"})
    case("C3-swift-case", lambda p: write(p, "apple/App/Bad.swift", 'func f(_ a: String) -> Int { switch a { case "codex": 1; default: 0 } }\n'), {"C3"})
    case("C3-adapter-id", lambda p: write(p, "desktop/src/renderer/src/bad.ts", 'export const f = (a: string) => a === "shell";\n'), {"C3"})
    case("C3-after-url-string", lambda p: write(p, "backend/src/hub/bad.ts", 'export const f = (a: string, u = "https://x") => a === "claude-code";\n'), {"C3"})
    case("C3-display-name", lambda p: write(p, "desktop/src/renderer/src/bad.ts", 'export const f = (n: string) => n === "Claude Code";\n'), {"C3"})
    case("C3-array-includes", lambda p: write(p, "desktop/src/renderer/src/bad.ts", 'export const f = (a: string) => ["claude-code", "codex"].includes(a);\n'), {"C3"})
    case("C3-set-has", lambda p: write(p, "backend/src/node/bad.ts", 'const TERMINAL_ONLY = new Set(["shell"]);\nexport const f = (a: string) => new Set(["shell", "agy"]).has(a);\n'), {"C3"})
    case("C3-swift-contains", lambda p: write(p, "apple/Sources/CoveKit/Bad.swift", 'func f(_ a: String) -> Bool { ["codex", "claude"].contains(a) }\n'), {"C3"})
    case("C3-regex-test", lambda p: write(p, "backend/src/hub/bad.ts", "export const f = (m: string) => /^opus/i.test(m);\n"), {"C3"})
    case("C3-match-regex", lambda p: write(p, "backend/src/hub/bad.ts", "export const f = (m: string) => m.match(/gpt-5/);\n"), {"C3"})
    case("C3-semver-call", lambda p: write(p, "backend/src/node/bad.ts", 'export const f = (v: string) => semver.gte(v, "2.1.0");\n'), {"C3"})
    case("C3-swift-version-compare", lambda p: write(p, "apple/Sources/CoveKit/Bad.swift", 'let newer = v.compare("2.1", options: .numeric) != .orderedAscending\n'), {"C3"})
    case(
        "C3-name-dictionary-ok",
        lambda p: write(p, "desktop/src/renderer/src/ok.ts", 'export const ICONS: Record<string, string> = { "claude-code": "c.svg", codex: "x.svg", shell: "s.svg" };\nexport const icon = (id: string) => ICONS[id];\nexport const ids = ["claude-code", "codex"];\n'),
        set(),
    )
    case("C3-allowed", lambda p: write(p, "backend/src/hub/ok.ts", 'export const f = (a: string) => a === "claude"; // check-code: allow-agent-name upstream bug, drop after 2.2\n'), set())
    case("C4-test-settimeout", lambda p: write(p, "backend/test/bad.test.ts", "await new Promise((r) => setTimeout(r, 100));\n"), {"C4"})
    case("C4-swift-task-sleep", lambda p: write(p, "apple/Tests/CoveKitTests/BadTests.swift", "try await Task.sleep(for: .seconds(1))\n"), {"C4"})
    case("C4-ci-sleep", lambda p: write(p, ".github/workflows/ci.yml", "jobs:\n  t:\n    steps:\n      - run: sleep 5 && bun test\n"), {"C4"})
    case("C4-test-setinterval", lambda p: write(p, "backend/test/bad.test.ts", "const t = setInterval(tick, 50);\n"), {"C4"})
    case("C4-test-date-now", lambda p: write(p, "backend/test/bad.test.ts", "const host = createHost({ now: Date.now });\n"), {"C4"})
    case("C4-test-new-date", lambda p: write(p, "desktop/test/bad.test.ts", "const t = new Date();\nconst ok = new Date(0);\n"), {"C4"})
    case("C4-swift-test-date", lambda p: write(p, "apple/Tests/CoveKitTests/BadTests.swift", "let now = Date()\nlet fixed = Date(timeIntervalSince1970: 0)\n"), {"C4"})
    case("C4-fixed-date-ok", lambda p: write(p, "backend/test/ok.test.ts", "const NOW = Date.UTC(2026, 11, 6);\nconst at = new Date(NOW);\n"), set())
    case("C4-source-clock-ok", lambda p: write(p, "backend/src/platform/clock.ts", "export const now = () => Date.now();\n"), set())
    case("C4-python-design-check", lambda p: write(p, "design/checks/regress.py", "await pg.wait_for_timeout(50)\n"), {"C4"})
    case("C4-python-test-file", lambda p: write(p, "backend/tools/test_export.py", "import time\ntime.sleep(1)\n"), {"C4"})
    case("C4-python-comment-ok", lambda p: write(p, "design/checks/ok.py", "await pg.wait_for_selector('.row')  # not wait_for_timeout(50)\n"), set())
    case("C4-python-allowed", lambda p: write(p, "design/checks/ok.py", "await pg.wait_for_timeout(50)  # check-code: allow-wait the CSS transition has no end event here\n"), set())
    case("C4-allowed", lambda p: write(p, "backend/test/ok.test.ts", "setTimeout(done, 0); // check-code: allow-wait yields one macrotask, no fixed delay\n"), set())
    case("C4-source-timer-ok", lambda p: write(p, "backend/src/platform/timer.ts", "export const later = (f: () => void, ms: number) => setTimeout(f, ms);\n"), set())
    case("C5-ts-nocheck", lambda p: write(p, "backend/src/hub/bad.ts", "// @ts-nocheck\nexport const a = 1;\n"), {"C5"})
    case("C5-expect-error-source", lambda p: write(p, "desktop/src/main/bad.ts", "// @ts-expect-error wrong types upstream\nexport const a: number = 'x';\n"), {"C5"})
    case("C5-expect-error-test-no-reason", lambda p: write(p, "backend/test/bad.test.ts", "// @ts-expect-error\nf(1);\n"), {"C5"})
    case("C5-expect-error-test-reason", lambda p: write(p, "backend/test/ok.test.ts", "// @ts-expect-error passes a number on purpose to test the parser\nf(1);\n"), set())
    case("C5-double-cast", lambda p: write(p, "backend/test/bad.test.ts", "const a = b as unknown as string[];\n"), {"C5"})
    case("C5-json-cast", lambda p: write(p, "backend/src/hub/bad.ts", "export const a = JSON.parse(readFileSync(f, 'utf8')) as Secrets;\n"), {"C5"})
    case("C5-json-as-const-ok", lambda p: write(p, "backend/src/hub/ok.ts", "export const a = schema.parse(JSON.parse(text));\nexport const b = [1] as const;\n"), set())
    case("C5-biome-ignore-short", lambda p: write(p, "backend/src/hub/bad.ts", "// biome-ignore lint/style/noProcessEnv: ok\nexport const a = 1;\n"), {"C5"})
    case("C5-biome-ignore-all", lambda p: write(p, "backend/src/hub/bad.ts", "// biome-ignore-all lint/style/noProcessEnv: the whole file reads env\nexport const a = 1;\n"), {"C5"})
    case("C5-biome-ignore-reason", lambda p: write(p, "backend/src/hub/ok.ts", "// biome-ignore lint/style/noProcessEnv: the launcher passes the token through env\nexport const a = 1;\n"), set())
    case("C5-unchecked-sendable", lambda p: write(p, "apple/Sources/CoveKit/Bad.swift", "final class Box: @unchecked Sendable {}\n"), {"C5"})
    case("C5-unchecked-sendable-reason", lambda p: write(p, "apple/Sources/CoveKit/Ok.swift", "// All state is behind `lock`.\nfinal class Box: @unchecked Sendable {}\n"), set())
    case("C6-bare-todo", lambda p: write(p, "backend/src/hub/bad.ts", "// TODO: persist this\nexport const a = 1;\n"), {"C6"})
    case("C6-fixme", lambda p: write(p, "apple/Sources/CoveKit/Bad.swift", "// FIXME(m1): racy\nlet a = 1\n"), {"C6"})
    case("C6-hack", lambda p: write(p, "desktop/src/main/bad.ts", "export const a = 1; // HACK around electron\n"), {"C6"})
    case("C6-todo-no-text", lambda p: write(p, "backend/src/hub/bad.ts", "// TODO(m1):\nexport const a = 1;\n"), {"C6"})
    case("C6-todo-scoped", lambda p: write(p, "backend/src/hub/ok.ts", "// TODO(m1): move sessions into the outbox\nexport const a = 1;\n"), set())
    case("C7-stale-runtime", lambda p: write(p, "desktop/package.json", json.dumps({"devDependencies": {"electron": "^45"}})), {"C7"})
    case("C7-stale-dev", lambda p: write(p, "desktop/package.json", json.dumps({"dependencies": {"react": "^19"}})), {"C7"})
    case("C7-stale-scope", lambda p: write(p, "backend/package.json", json.dumps({"dependencies": {"zod": "^4", "@agent-bridge/client": "workspace:*"}})), {"C7"})
    case("C7-stale-swift", lambda p: write(p, "apple/Package.swift", "let package = Package(dependencies: [])"), {"C7"})
    case("C7-stale-xcodegen", lambda p: write(p, "apple/project.yml", "packages: {}"), {"C7"})
    case("C7-removed-manifest", lambda p: (p / "desktop/package.json").unlink(), {"C7"})
    case("C7-backend-runtime-unlisted", lambda p: write(p, "backend/package.json", json.dumps({"dependencies": {"@agent-bridge/client": "workspace:*", "zod": "^4", "lodash": "^4"}, "devDependencies": {"@agent-bridge/conformance": "workspace:*"}})), {"C7"})
    case("C7-dev-as-runtime", lambda p: write(p, "desktop/package.json", json.dumps({"dependencies": {"react": "^19", "electron": "^45"}, "devDependencies": {"electron": "^45"}})), {"C7"})
    case("C7-desktop-ok", lambda p: write(p, "desktop/package.json", json.dumps({"dependencies": {"react": "^19"}, "devDependencies": {"electron": "^45"}})), set())
    case("C7-scope-pattern-ok", lambda p: write(p, "backend/package.json", json.dumps({"dependencies": {"@agent-bridge/client": "workspace:*"}, "peerDependencies": {"zod": "^4"}, "devDependencies": {"@agent-bridge/conformance": "workspace:*"}})), set())
    case("C7-root-runtime", lambda p: write(p, "package.json", json.dumps({"dependencies": {"typescript": "^7"}, "devDependencies": {"typescript": "^7"}})), {"C7"})
    case("C7-swift-unlisted", lambda p: write(p, "apple/Package.swift", 'let package = Package(dependencies: [\n    .package(url: "https://github.com/apple/swift-log.git", from: "1.0.0"),\n])\n'), {"C7"})
    case("C7-swift-listed", lambda p: write(p, "apple/Package.swift", 'let package = Package(dependencies: [\n    .package(url: "https://example.org/AgentBridgeKit.git", from: "1.0.0"),\n])\n'), set())
    case("C7-xcodegen-unlisted", lambda p: write(p, "apple/project.yml", "packages:\n  CoveKit:\n    path: .\n  Lottie:\n    url: https://github.com/airbnb/lottie-ios\n"), {"C7"})
    case("C7-xcodegen-listed", lambda p: write(p, "apple/project.yml", "packages:\n  CoveKit:\n    path: .\n  MarkdownUI:\n    url: https://github.com/gonzalezreal/swift-markdown-ui\n    exactVersion: 2.4.1\n"), set())
    case("C8-import-meta-env", lambda p: write(p, "desktop/src/renderer/src/sidebar/bad.ts", "export const dev = import.meta.env.DEV;\n"), {"C8"})
    case("C8-bun-env", lambda p: write(p, "backend/src/platform/bad.ts", "export const home = Bun.env.HOME;\n"), {"C8"})
    case("C8-config-module-ok", lambda p: write(p, "desktop/src/renderer/src/config.ts", "export const dev = import.meta.env.DEV;\n"), set())
    case("C8-swift-environment", lambda p: write(p, "apple/Sources/CoveKit/Bad.swift", 'let home = ProcessInfo.processInfo.environment["HOME"]\n'), {"C8"})
    case("C8-swift-userdefaults", lambda p: write(p, "apple/App/Bad.swift", 'let v = UserDefaults.standard.string(forKey: "k")\n'), {"C8"})
    case("C8-swift-appstorage", lambda p: write(p, "apple/App/BadView.swift", '@AppStorage("k") var k = ""\n'), {"C8"})
    case("C8-swift-config-ok", lambda p: write(p, "apple/Sources/CoveKit/Config.swift", 'let home = ProcessInfo.processInfo.environment["HOME"]\n'), set())
    case("C9-void-call", lambda p: write(p, "backend/src/hub/bad.ts", "export const f = () => void g();\n"), {"C9"})
    case("C9-void-jsx-handler", lambda p: write(p, "desktop/src/renderer/src/Bad.tsx", "export const B = () => <button onClick={() => void save()} />;\n"), {"C9"})
    case("C9-void-iife", lambda p: write(p, "desktop/src/main/bad.ts", "void (async () => {\n  await start();\n})();\n"), {"C9"})
    case(
        "C9-void-types-ok",
        lambda p: write(
            p,
            "backend/src/hub/ok.ts",
            "export function f(): void {}\nexport type H = () => void;\nexport type P = Promise<void> | void;\nexport const g = (cb: (x: void) => void, y: Array<void>): void => cb(undefined);\nexport const s = \"void x\"; // void here\n",
        ),
        set(),
    )
    for name, sql in (
        ("select", "select * from clients"),
        ("alias", "select a.id, r.* from runs r"),
        ("returning", "update clients set name = $1 returning *"),
        ("two-lines", "select\n  * from clients"),
        ("alias-on-next-line", "select a.id,\n  r.* from runs r"),
        ("distinct", "select distinct * from clients"),
        ("distinct-on", "select distinct on (a.id) a.* from clients a"),
        ("all", "select all * from clients"),
        ("no-space", "select*from clients"),
        ("schema", "select public.clients.* from public.clients"),
        ("quoted", 'select "c".* from clients "c"'),
        ("last", "select id, * from clients"),
        ("template", "select ${alias}.* from clients c"),
    ):
        case(f"C14-{name}", lambda p: write(p, "backend/src/hub/bad.ts", f"export const q = `{sql}`;\n"), {"C14"})
    case(
        "C14-named-ok",
        lambda p: write(
            p,
            "backend/src/hub/ok.ts",
            "/** Never select *\n * from a table. */\nexport const q = `select count(*), a.id * 2, 3 * a.n from runs a`; // not select *\nexport const r = [/x.*y/, /,.*/];\n/* select * from runs */\n",
        ),
        set(),
    )
    case("C10-swift-lowercase", lambda p: write(p, "apple/App/rootView.swift", "struct RootView {}\n"), {"C10"})
    case("C10-swift-snake", lambda p: write(p, "apple/Sources/CoveKit/machine_list.swift", "struct MachineList {}\n"), {"C10"})
    case("C10-swift-extension-ok", lambda p: write(p, "apple/Sources/CoveKit/Machine+Codable.swift", "extension Machine {}\n"), set())
    case("C11-app-imports-abp", lambda p: write(p, "apple/App/Bad.swift", "import AgentBridgeKit\nimport SwiftUI\n"), {"C11"})
    case("C11-app-urlsession", lambda p: write(p, "apple/App/Bad.swift", "let s = URLSession.shared\n"), {"C11"})
    case("C11-app-keychain", lambda p: write(p, "apple/App/Bad.swift", "let status = SecItemCopyMatching(query, &item)\n"), {"C11"})
    case("C11-covekit-ok", lambda p: write(p, "apple/Sources/CoveKit/Net.swift", "import AgentBridgeKit\nlet s = URLSession.shared\nlet f = FileManager.default\n"), set())
    case("C12-swift-print", lambda p: write(p, "apple/Sources/CoveKit/Bad.swift", 'func f() { print("connected") }\n'), {"C12"})
    case("C12-swift-nslog", lambda p: write(p, "apple/App/Bad.swift", 'func f() { NSLog("x") }\n'), {"C12"})
    case("C12-swift-test-ok", lambda p: write(p, "apple/Tests/CoveKitTests/OkTests.swift", 'func f() { print("debug") }\n'), set())
    case("C12-swift-logger-ok", lambda p: write(p, "apple/Sources/CoveKit/Ok.swift", 'func f() { logger.info("x"); let s = "print(x)"; printer.print(s) }\n'), set())
    case("C13-covekit-apple-localization", lambda p: write(p, "apple/Sources/CoveKit/Bad.swift", 'let s = String(localized: "The hub")\n'), {"C13"})
    case("C13-covekit-multiline-init", lambda p: write(p, "apple/Tests/CoveKitTests/BadTests.swift", 'let s = Foundation.String.init(\n    localized: "The hub")\n'), {"C13"})
    case("C13-covekit-portable", lambda p: write(p, "apple/Sources/CoveKit/Ok.swift", 'let s = NSLocalizedString("The hub", comment: "")\n// String(localized:) is Apple-only\nlet example = "String(localized: key)"\n'), set())
    case("C13-app-localization-ok", lambda p: write(p, "apple/App/Ok.swift", 'let s = String(localized: "The hub")\n'), set())
    for name, apple_only, portable in (
        ("inferred-init", 'let s: String = .init(localized: "The hub")', 'let s: String = .init("The hub")'),
        ("attributed-string", 'let s = AttributedString(localized: "The hub")', 'let s = AttributedString(NSLocalizedString("The hub", comment: ""))'),
        ("localization-resource", 'let key: Foundation.LocalizedStringResource = "The hub"', 'let text = "LocalizedStringResource"'),
    ):
        case(f"C13-{name}", lambda p: write(p, "apple/Sources/CoveKit/Example.swift", apple_only + "\n"), {"C13"})
        case(f"C13-{name}-portable", lambda p: write(p, "apple/Sources/CoveKit/Example.swift", portable + "\n"), set())
    for name, use in (
        ("observable", "@Observable final class Model {}"),
        ("observation-ignored", "@Observation.ObservationIgnored var value = 0"),
        ("observation-tracking", "withObservationTracking({ value }, onChange: {})"),
    ):
        case(f"C13-{name}-without-import", lambda p: write(p, "apple/Tests/CoveKitTests/Example.swift", "// import Observation\n" + use + "\n"), {"C13"})
        case(f"C13-{name}-with-import", lambda p: write(p, "apple/Tests/CoveKitTests/Example.swift", "import Observation\n" + use + "\n"), set())
    case("C13-observation-mentions-only", lambda p: write(p, "apple/Sources/CoveKit/Ok.swift", '// @Observable\nlet name = "@ObservationIgnored withObservationTracking"\n'), set())
    case("C0-marker-without-reason", lambda p: write(p, "backend/test/ok.test.ts", "setTimeout(done, 0); // check-code: allow-wait\n"), {"C0", "C4"})
    case("C0-marker-short-reason", lambda p: write(p, "backend/src/hub/ok.ts", 'export const f = (a: string) => a === "claude"; // check-code: allow-agent-name x\n'), {"C0", "C3"})
    case("C0-unknown-marker", lambda p: write(p, "backend/src/hub/ok.ts", "export const a = 1; // check-code: allow-anything because\n"), {"C0"})
    case("C0-ci-marker-without-reason", lambda p: write(p, ".github/workflows/ci.yml", "jobs:\n  t:\n    steps:\n      - run: sleep 5 # check-code: allow-wait\n"), {"C0", "C4"})
    bad_c3 = 'export const f = (a: string) => a === "claude";\nexport const g = (a: string) => a === "codex";\n'
    case("baseline-covers", lambda p: write(p, "backend/src/hub/old.ts", bad_c3), set(), {"C3": {"backend/src/hub/old.ts": 2}})
    case("baseline-exceeded", lambda p: write(p, "backend/src/hub/old.ts", bad_c3), {"C3"}, {"C3": {"backend/src/hub/old.ts": 1}})
    case("baseline-stale-count", lambda p: write(p, "backend/src/hub/old.ts", bad_c3), {"C0"}, {"C3": {"backend/src/hub/old.ts": 3}})
    case("baseline-missing-file", lambda _: None, {"C0"}, {"C3": {"backend/src/hub/gone.ts": 1}})
    return ok


def main() -> None:
    parser = argparse.ArgumentParser(description="Cove coding-convention check")
    parser.add_argument("--self-test", action="store_true", help="run the built-in positive/negative self-tests")
    parser.add_argument("--root", type=Path, help="check another code tree (doesn't read the baseline)")
    args = parser.parse_args()
    if args.self_test:
        sys.exit(0 if self_test() else 1)
    if args.root:
        rep = run_checks(args.root.resolve())
    else:
        rep = apply_baseline(ROOT, run_checks(ROOT), load_baseline(BASELINE))
    for line in rep.errors:
        print(line)
    if rep.errors:
        print(f"\ncheck-code: {len(rep.errors)} error")
        sys.exit(1)
    print("check-code: ok")


if __name__ == "__main__":
    main()
