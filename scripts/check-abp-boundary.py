#!/usr/bin/env python3
"""ABP independence and boundary check.

Rules:
  B1  TS/JS import/export/require inside abp/ cannot leave abp/ or reference @cove/* or other top-level directories.
  B2  tsconfig*.json inside abp/ (extends, paths, references, baseUrl, rootDir, outDir, include, files) cannot point outside abp/.
  B3  package.json inside abp/ may depend only on @agent-bridge/* and ABP's existing third-party dependencies (zod; tools/dev may also use @xterm/headless), and cannot reference paths outside abp/.
  B4  Package.swift inside abp/ cannot depend on local paths outside abp/ or on external Cove repositories.
  B5  Markdown links inside abp/ (including image links) cannot leave abp/.
  B6  The name Cove must not appear inside abp/ (including coved, CoveKit, @cove/).
  B7  The reverse boundary: backend/, desktop/ and apple/ may use ABP only through package names (@agent-bridge/*, AgentBridgeKit), not by referencing abp/ internal source file paths.

Usage:
  python3 scripts/check-abp-boundary.py             check the current repository
  python3 scripts/check-abp-boundary.py --self-test run the built-in positive/negative self-tests

Any error exits with code 1.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import tempfile
import urllib.parse
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

SKIP_DIRS = {".git", "node_modules", "dist", ".build", ".swiftpm", "DerivedData", "__pycache__"}
BINARY_SUFFIXES = {
    ".png",
    ".jpg",
    ".jpeg",
    ".gif",
    ".ico",
    ".webp",
    ".woff",
    ".woff2",
    ".ttf",
    ".otf",
    ".pdf",
    ".sqlite",
    ".db",
    ".zip",
    ".gz",
    ".tar",
}
TS_JS_SUFFIXES = {".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"}

# allowlist of ABP's existing third-party dependencies (package paths relative to the abp/ root; "*" means allowed anywhere in abp/)
ALLOWED_ABP_EXTERNAL_DEPS: dict[str, set[str]] = {
    "*": {"zod"},
    "tools/dev/package.json": {"@xterm/headless"},
}

COVE_NAME_RE = re.compile(r"\bcove(?:d|kit)?\b|@cove/", re.I)
FORBIDDEN_TOP_PREFIXES = ("backend/", "apple/", "desktop/", "design/", "docs/", "scripts/", "vendor/")
DEEP_ABP_SPECIFIER_RE = re.compile(r"^@agent-bridge/[^/]+/(?:src|dist)(?:/|$)")
APPLE_ALLOWED_ABP_PKG = "abp/swift/AgentBridgeKit"


class Report:
    def __init__(self) -> None:
        self.errors: list[str] = []

    def error(self, rule: str, location: str, msg: str) -> None:
        self.errors.append(f"{location}: error {rule} {msg}")


def is_within(path: Path, base: Path) -> bool:
    try:
        path.resolve().relative_to(base.resolve())
        return True
    except ValueError:
        return False


def walk_files(base: Path) -> list[Path]:
    if not base.is_dir():
        return []
    out: list[Path] = []
    for p in sorted(base.rglob("*")):
        if not p.is_file():
            continue
        rel_parts = p.relative_to(base).parts
        if any(part in SKIP_DIRS for part in rel_parts):
            continue
        out.append(p)
    return out


def strip_js_comments(text: str) -> str:
    """Replace // and /* */ comments in JS/TS/JSONC with spaces, keeping newlines and string contents."""
    out: list[str] = []
    i, n = 0, len(text)
    while i < n:
        c = text[i]
        if c in ('"', "'", "`"):
            q = c
            out.append(c)
            i += 1
            while i < n:
                ch = text[i]
                if ch == "\\" and i + 1 < n:
                    out.append(text[i : i + 2])
                    i += 2
                    continue
                out.append(ch)
                i += 1
                if ch == q:
                    break
                if q != "`" and ch == "\n":
                    break
            continue
        if text.startswith("//", i):
            j = text.find("\n", i)
            j = n if j < 0 else j
            out.append(" " * (j - i))
            i = j
            continue
        if text.startswith("/*", i):
            j = text.find("*/", i + 2)
            j = n if j < 0 else j + 2
            out.extend("\n" if ch == "\n" else " " for ch in text[i:j])
            i = j
            continue
        out.append(c)
        i += 1
    return "".join(out)


def strip_swift_comments(text: str) -> str:
    """Replace // and nestable /* */ comments in Swift with spaces, keeping newlines and string contents."""
    out: list[str] = []
    i, n = 0, len(text)
    depth = 0
    in_str = False
    triple = False
    while i < n:
        c = text[i]
        if depth:
            if text.startswith("/*", i):
                depth += 1
                out.append("  ")
                i += 2
                continue
            if text.startswith("*/", i):
                depth -= 1
                out.append("  ")
                i += 2
                continue
            out.append("\n" if c == "\n" else " ")
            i += 1
            continue
        if in_str:
            if c == "\\" and i + 1 < n:
                out.append(text[i : i + 2])
                i += 2
                continue
            if triple and text.startswith('"""', i):
                in_str = False
                triple = False
                out.append('"""')
                i += 3
                continue
            if not triple and (c == '"' or c == "\n"):
                in_str = False
            out.append(c)
            i += 1
            continue
        if text.startswith('"""', i):
            in_str = True
            triple = True
            out.append('"""')
            i += 3
            continue
        if c == '"':
            in_str = True
            out.append(c)
            i += 1
            continue
        if text.startswith("//", i):
            j = text.find("\n", i)
            j = n if j < 0 else j
            out.append(" " * (j - i))
            i = j
            continue
        if text.startswith("/*", i):
            depth = 1
            out.append("  ")
            i += 2
            continue
        out.append(c)
        i += 1
    return "".join(out)


def parse_jsonc(path: Path) -> dict:
    raw = strip_js_comments(path.read_text(encoding="utf-8"))
    # Strip trailing commas before ] or }
    cleaned = re.sub(r",(\s*[}\]])", r"\1", raw)
    return json.loads(cleaned)


IMPORT_FROM_RE = re.compile(
    r"""(?:^|[;\n])\s*(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?["']([^"'\n]+)["']""",
)
DYNAMIC_IMPORT_RE = re.compile(r"""\b(?:import|require)\s*\(\s*["']([^"'\n]+)["']\s*\)""")


def extract_ts_specifiers(text: str) -> list[tuple[int, str]]:
    code = strip_js_comments(text)
    results: list[tuple[int, str]] = []
    seen: set[tuple[int, str]] = set()
    for rx in (IMPORT_FROM_RE, DYNAMIC_IMPORT_RE):
        for m in rx.finditer(code):
            spec = m.group(1)
            lineno = code.count("\n", 0, m.start(1)) + 1
            key = (lineno, spec)
            if key not in seen:
                seen.add(key)
                results.append(key)
    return sorted(results)


def check_abp_imports(root: Path, abp: Path, rep: Report) -> None:
    for p in walk_files(abp):
        if p.suffix not in TS_JS_SUFFIXES:
            continue
        rel = p.relative_to(root).as_posix()
        text = p.read_text(encoding="utf-8", errors="replace")
        for lineno, spec in extract_ts_specifiers(text):
            if spec.startswith((".", "/")):
                target = Path(spec) if spec.startswith("/") else (p.parent / spec)
                if not is_within(target, abp):
                    rep.error("B1", f"{rel}:{lineno}", f"module import inside abp/ leaves abp/: `{spec}`")
            elif spec.startswith("@cove/") or spec == "cove" or spec.startswith(FORBIDDEN_TOP_PREFIXES) or spec.startswith("abp/"):
                rep.error("B1", f"{rel}:{lineno}", f"importing modules from outside the repository is not allowed inside abp/: `{spec}`")


def check_abp_tsconfigs(root: Path, abp: Path, rep: Report) -> None:
    for p in walk_files(abp):
        if not (p.name.startswith("tsconfig") and p.suffix == ".json"):
            continue
        rel = p.relative_to(root).as_posix()
        data = parse_jsonc(p)
        cfg_dir = p.parent

        def verify_path(field: str, raw_val: str, base_dir: Path) -> None:
            val = raw_val.strip()
            if not val:
                return
            cleaned = val.replace("*", "x")
            if val.startswith((".", "/")):
                target = Path(cleaned) if val.startswith("/") else (base_dir / cleaned)
                if not is_within(target, abp):
                    rep.error("B2", rel, f"tsconfig `{field}` leaves abp/: `{raw_val}`")
            elif val.startswith("@cove/") or val.startswith(FORBIDDEN_TOP_PREFIXES) or val.startswith("abp/"):
                rep.error("B2", rel, f"tsconfig `{field}` references a target outside abp/: `{raw_val}`")

        extends = data.get("extends")
        if isinstance(extends, str):
            verify_path("extends", extends, cfg_dir)
        elif isinstance(extends, list):
            for item in extends:
                if isinstance(item, str):
                    verify_path("extends", item, cfg_dir)

        co = data.get("compilerOptions", {})
        if isinstance(co, dict):
            base_url = co.get("baseUrl")
            base_dir = cfg_dir
            if isinstance(base_url, str):
                verify_path("compilerOptions.baseUrl", base_url, cfg_dir)
                base_dir = (cfg_dir / base_url).resolve()
            for opt in ("rootDir", "outDir", "tsBuildInfoFile"):
                val = co.get(opt)
                if isinstance(val, str):
                    verify_path(f"compilerOptions.{opt}", val, cfg_dir)
            for opt in ("rootDirs", "typeRoots"):
                vals = co.get(opt)
                if isinstance(vals, list):
                    for item in vals:
                        if isinstance(item, str):
                            verify_path(f"compilerOptions.{opt}", item, cfg_dir)
            paths = co.get("paths")
            if isinstance(paths, dict):
                for key, targets in paths.items():
                    if isinstance(targets, list):
                        for t in targets:
                            if isinstance(t, str):
                                verify_path(f"compilerOptions.paths[{key}]", t, base_dir)

        refs = data.get("references")
        if isinstance(refs, list):
            for ref in refs:
                if isinstance(ref, dict) and isinstance(ref.get("path"), str):
                    verify_path("references", ref["path"], cfg_dir)

        for field in ("include", "files"):
            vals = data.get(field)
            if isinstance(vals, list):
                for item in vals:
                    if isinstance(item, str):
                        verify_path(field, item, cfg_dir)


def check_abp_packages(root: Path, abp: Path, rep: Report) -> None:
    for p in walk_files(abp):
        if p.name != "package.json":
            continue
        rel = p.relative_to(root).as_posix()
        rel_abp = p.relative_to(abp).as_posix()
        data = json.loads(p.read_text(encoding="utf-8"))
        allowed_ext = ALLOWED_ABP_EXTERNAL_DEPS["*"] | ALLOWED_ABP_EXTERNAL_DEPS.get(rel_abp, set())

        for section in ("dependencies", "devDependencies", "peerDependencies", "optionalDependencies"):
            deps = data.get(section)
            if not isinstance(deps, dict):
                continue
            for name, spec in deps.items():
                spec_str = str(spec)
                if spec_str.startswith(("file:", "link:", "portal:")):
                    raw_path = spec_str.split(":", 1)[1]
                    target = Path(raw_path) if raw_path.startswith("/") else (p.parent / raw_path)
                    if not is_within(target, abp):
                        rep.error("B3", rel, f"`{section}.{name}` path leaves abp/: `{spec_str}`")
                if name.startswith("@agent-bridge/"):
                    continue
                if name not in allowed_ext:
                    rep.error("B3", rel, f"`{section}` contains an unauthorized dependency `{name}` (only @agent-bridge/* and ABP's existing third-party dependencies are allowed)")

        workspaces = data.get("workspaces")
        ws_list = workspaces if isinstance(workspaces, list) else (workspaces.get("packages", []) if isinstance(workspaces, dict) else [])
        for w in ws_list:
            if isinstance(w, str):
                cleaned = w.lstrip("!").replace("*", "x")
                target = Path(cleaned) if cleaned.startswith("/") else (p.parent / cleaned)
                if not is_within(target, abp):
                    rep.error("B3", rel, f"`workspaces` leaves abp/: `{w}`")


SWIFT_PKG_PATH_RE = re.compile(r"""\.package\s*\([^)]*?\bpath\s*:\s*"([^"]+)"[^)]*\)""", re.S)
SWIFT_PKG_URL_RE = re.compile(r"""\.package\s*\([^)]*?\burl\s*:\s*"([^"]+)"[^)]*\)""", re.S)


def check_abp_swift(root: Path, abp: Path, rep: Report) -> None:
    for p in walk_files(abp):
        if p.name != "Package.swift":
            continue
        rel = p.relative_to(root).as_posix()
        code = strip_swift_comments(p.read_text(encoding="utf-8", errors="replace"))
        for m in SWIFT_PKG_PATH_RE.finditer(code):
            raw_path = m.group(1)
            lineno = code.count("\n", 0, m.start(1)) + 1
            target = Path(raw_path) if raw_path.startswith("/") else (p.parent / raw_path)
            if not is_within(target, abp):
                rep.error("B4", f"{rel}:{lineno}", f"abp/ Swift package dependency path leaves abp/: `{raw_path}`")
        for m in SWIFT_PKG_URL_RE.finditer(code):
            url = m.group(1)
            lineno = code.count("\n", 0, m.start(1)) + 1
            rep.error("B4", f"{rel}:{lineno}", f"the abp/ Swift package may not add external URL dependencies: `{url}`")


MD_LINK_RE = re.compile(r"!?\[[^\]]*\]\(([^)\s]+)(?:\s+[\"'][^\"']*[\"'])?\)")


def check_abp_markdown_links(root: Path, abp: Path, rep: Report) -> None:
    for p in walk_files(abp):
        if p.suffix != ".md":
            continue
        rel = p.relative_to(root).as_posix()
        in_fence = False
        fence_ch = ""
        for lineno, line in enumerate(p.read_text(encoding="utf-8", errors="replace").splitlines(), 1):
            fm = re.match(r"^\s*(`{3,}|~{3,})", line)
            if fm:
                ch = fm.group(1)[0]
                if not in_fence:
                    in_fence = True
                    fence_ch = ch
                    continue
                if ch == fence_ch:
                    in_fence = False
                    fence_ch = ""
                    continue
            if in_fence:
                continue
            for m in MD_LINK_RE.finditer(line):
                raw = m.group(1).strip()
                if raw.startswith(("http://", "https://", "mailto:", "tel:", "#")):
                    continue
                path_part = urllib.parse.unquote(raw.partition("#")[0])
                if not path_part:
                    continue
                if path_part.startswith("/"):
                    rep.error("B5", f"{rel}:{lineno}", f"abp/ Markdown links cannot use repository-root paths: `{raw}`")
                    continue
                target = (p.parent / path_part).resolve()
                if not is_within(target, abp):
                    rep.error("B5", f"{rel}:{lineno}", f"abp/ Markdown link leaves abp/: `{raw}`")


def check_abp_no_cove_name(root: Path, abp: Path, rep: Report) -> None:
    for p in walk_files(abp):
        if p.suffix.lower() in BINARY_SUFFIXES:
            continue
        rel = p.relative_to(root).as_posix()
        try:
            text = p.read_text(encoding="utf-8")
        except UnicodeDecodeError:
            continue
        for lineno, line in enumerate(text.splitlines(), 1):
            if COVE_NAME_RE.search(line):
                rep.error("B6", f"{rel}:{lineno}", "the name Cove must not appear inside abp/")


def check_cove_uses_abp_by_package(root: Path, abp: Path, rep: Report) -> None:
    # 1. backend/ (and future desktop/)
    for consumer in ("backend", "desktop"):
        cdir = root / consumer
        if not cdir.is_dir():
            continue
        for p in walk_files(cdir):
            rel = p.relative_to(root).as_posix()
            if p.suffix in TS_JS_SUFFIXES:
                text = p.read_text(encoding="utf-8", errors="replace")
                for lineno, spec in extract_ts_specifiers(text):
                    if spec.startswith((".", "/")):
                        target = Path(spec) if spec.startswith("/") else (p.parent / spec)
                        if is_within(target, abp):
                            rep.error("B7", f"{rel}:{lineno}", f"{consumer}/ may use ABP only through package names; relative paths into abp/ are forbidden: `{spec}`")
                    elif DEEP_ABP_SPECIFIER_RE.match(spec) or "abp/" in spec or "vendor/agent-bridge-protocol" in spec:
                        rep.error("B7", f"{rel}:{lineno}", f"{consumer}/ may use ABP only through package names; internal paths are forbidden: `{spec}`")

            elif p.name.startswith("tsconfig") and p.suffix == ".json":
                data = parse_jsonc(p)
                cfg_dir = p.parent

                def forbid_abp(field: str, raw_val: str, base_dir: Path) -> None:
                    val = raw_val.strip()
                    if not val:
                        return
                    if "vendor/agent-bridge-protocol" in val or val.startswith("abp/"):
                        rep.error("B7", rel, f"{consumer}/ tsconfig `{field}` must not point directly at abp/: `{raw_val}`")
                        return
                    if val.startswith((".", "/")):
                        cleaned = val.replace("*", "x")
                        target = Path(cleaned) if val.startswith("/") else (base_dir / cleaned)
                        if is_within(target, abp):
                            rep.error("B7", rel, f"{consumer}/ tsconfig `{field}` must not point at abp/ internal paths: `{raw_val}`")

                extends = data.get("extends")
                if isinstance(extends, str):
                    forbid_abp("extends", extends, cfg_dir)
                elif isinstance(extends, list):
                    for item in extends:
                        if isinstance(item, str):
                            forbid_abp("extends", item, cfg_dir)
                co = data.get("compilerOptions", {})
                if isinstance(co, dict):
                    base_dir = (cfg_dir / co["baseUrl"]).resolve() if isinstance(co.get("baseUrl"), str) else cfg_dir
                    paths = co.get("paths")
                    if isinstance(paths, dict):
                        for key, targets in paths.items():
                            if isinstance(targets, list):
                                for t in targets:
                                    if isinstance(t, str):
                                        forbid_abp(f"compilerOptions.paths[{key}]", t, base_dir)
                for ref in data.get("references", []) or []:
                    if isinstance(ref, dict) and isinstance(ref.get("path"), str):
                        forbid_abp("references", ref["path"], cfg_dir)
                for field in ("include", "files"):
                    for item in data.get(field, []) or []:
                        if isinstance(item, str):
                            forbid_abp(field, item, cfg_dir)

            elif p.name == "package.json":
                data = json.loads(p.read_text(encoding="utf-8"))
                for section in ("dependencies", "devDependencies", "peerDependencies", "optionalDependencies"):
                    deps = data.get(section)
                    if not isinstance(deps, dict):
                        continue
                    for name, spec in deps.items():
                        spec_str = str(spec)
                        if spec_str.startswith(("file:", "link:", "portal:")):
                            raw_path = spec_str.split(":", 1)[1]
                            target = Path(raw_path) if raw_path.startswith("/") else (p.parent / raw_path)
                            if is_within(target, abp):
                                rep.error("B7", rel, f"{consumer}/ package.json `{section}.{name}` should use the workspace package name rather than a path: `{spec_str}`")

    # 2. apple/
    apple_dir = root / "apple"
    if apple_dir.is_dir():
        allowed_swift_pkg = (root / APPLE_ALLOWED_ABP_PKG).resolve()
        for p in walk_files(apple_dir):
            rel = p.relative_to(root).as_posix()
            if p.name == "Package.swift":
                code = strip_swift_comments(p.read_text(encoding="utf-8", errors="replace"))
                for m in SWIFT_PKG_PATH_RE.finditer(code):
                    raw_path = m.group(1)
                    lineno = code.count("\n", 0, m.start(1)) + 1
                    target = (p.parent / raw_path).resolve()
                    if "vendor/agent-bridge-protocol" in raw_path:
                        rep.error("B7", f"{rel}:{lineno}", f"apple/ Package.swift still has the old submodule path: `{raw_path}`")
                    elif is_within(target, abp) and target != allowed_swift_pkg:
                        rep.error("B7", f"{rel}:{lineno}", f"apple/ Package.swift may only reference `{APPLE_ALLOWED_ABP_PKG}`, not `{raw_path}`")
            elif p.name == "project.yml":
                text = p.read_text(encoding="utf-8", errors="replace")
                for lineno, line in enumerate(text.splitlines(), 1):
                    if line.lstrip().startswith("#"):
                        continue
                    if "abp/" in line or "vendor/agent-bridge-protocol" in line:
                        rep.error("B7", f"{rel}:{lineno}", "apple/project.yml must not reference abp/ source file paths directly")
            elif p.suffix == ".swift":
                code = strip_swift_comments(p.read_text(encoding="utf-8", errors="replace"))
                for lineno, line in enumerate(code.splitlines(), 1):
                    if "../abp/" in line or "abp/swift/" in line or "vendor/agent-bridge-protocol" in line:
                        rep.error("B7", f"{rel}:{lineno}", "apple/ Swift code must not reference abp/ source file paths directly")


def run_checks(root: Path) -> Report:
    root = root.resolve()
    abp = root / "abp"
    rep = Report()
    if not abp.is_dir():
        rep.error("B0", "abp/", "the abp/ directory is missing")
        return rep

    check_abp_imports(root, abp, rep)
    check_abp_tsconfigs(root, abp, rep)
    check_abp_packages(root, abp, rep)
    check_abp_swift(root, abp, rep)
    check_abp_markdown_links(root, abp, rep)
    check_abp_no_cove_name(root, abp, rep)
    check_cove_uses_abp_by_package(root, abp, rep)
    return rep


def build_minimal_repo(tmp: Path) -> None:
    (tmp / "abp/packages/protocol/src").mkdir(parents=True)
    (tmp / "abp/tools/dev").mkdir(parents=True)
    (tmp / "abp/swift/AgentBridgeKit/Sources/AgentBridgeKit").mkdir(parents=True)
    (tmp / "backend/src").mkdir(parents=True)
    (tmp / "apple/Sources/CoveKit").mkdir(parents=True)

    (tmp / "tsconfig.base.json").write_text('{"extends": "./abp/tsconfig.base.json"}\n', encoding="utf-8")
    (tmp / "abp/tsconfig.base.json").write_text('{"compilerOptions": {"strict": true}}\n', encoding="utf-8")
    (tmp / "abp/tsconfig.json").write_text('{"extends": "./tsconfig.base.json"}\n', encoding="utf-8")
    (tmp / "abp/packages/protocol/package.json").write_text(
        json.dumps({"name": "@agent-bridge/protocol", "dependencies": {"zod": "^4.6.7"}}),
        encoding="utf-8",
    )
    (tmp / "abp/packages/protocol/src/index.ts").write_text("export const ok = 1;\n", encoding="utf-8")
    (tmp / "abp/tools/dev/package.json").write_text(
        json.dumps({"name": "@agent-bridge/dev", "dependencies": {"@agent-bridge/protocol": "workspace:*", "@xterm/headless": "^6.0.0"}}),
        encoding="utf-8",
    )
    (tmp / "abp/swift/AgentBridgeKit/Package.swift").write_text(
        '// swift-tools-version:6.0\nimport PackageDescription\nlet package = Package(name: "AgentBridgeKit")\n',
        encoding="utf-8",
    )
    (tmp / "abp/README.md").write_text("# ABP\n\nSee [spec](tsconfig.json).\n", encoding="utf-8")
    (tmp / "backend/package.json").write_text(
        json.dumps({"name": "@cove/backend", "dependencies": {"@agent-bridge/protocol": "workspace:*"}}),
        encoding="utf-8",
    )
    (tmp / "backend/tsconfig.json").write_text('{"extends": "../tsconfig.base.json"}\n', encoding="utf-8")
    (tmp / "backend/src/index.ts").write_text('import { ok } from "@agent-bridge/protocol";\nexport { ok };\n', encoding="utf-8")
    (tmp / "apple/Package.swift").write_text(
        '// swift-tools-version:6.2\nlet package = Package(dependencies: [.package(path: "../abp/swift/AgentBridgeKit")])\n',
        encoding="utf-8",
    )
    (tmp / "apple/Sources/CoveKit/Conn.swift").write_text("import AgentBridgeKit\n", encoding="utf-8")


def self_test() -> bool:
    ok = True

    def case(name: str, mutate, expect_rules: set[str]) -> None:
        nonlocal ok
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            build_minimal_repo(tmp)
            mutate(tmp)
            rep = run_checks(tmp)
            got = {line.split(" error ", 1)[1].split(" ", 1)[0] for line in rep.errors}
            passed = got == expect_rules
            print(f"{'PASS' if passed else 'FAIL'} {name}" + ("" if passed else f" (expect={sorted(expect_rules)}, got={sorted(got)}, errors={rep.errors})"))
            if not passed:
                ok = False

    case("baseline-clean", lambda _: None, set())
    case("B1-abp-relative-import-escape", lambda p: (p / "abp/packages/protocol/src/index.ts").write_text('import x from "../../../../backend/src/index.js";\n', encoding="utf-8"), {"B1"})
    case("B1-abp-cove-package-import", lambda p: (p / "abp/packages/protocol/src/index.ts").write_text('import x from "@cove/backend";\n', encoding="utf-8"), {"B1", "B6"})
    case("B2-abp-tsconfig-extends-escape", lambda p: (p / "abp/tsconfig.json").write_text('{"extends": "../tsconfig.base.json"}\n', encoding="utf-8"), {"B2"})
    case("B2-abp-tsconfig-paths-escape", lambda p: (p / "abp/tsconfig.json").write_text('{"compilerOptions":{"paths":{"x":["../backend/src/index.ts"]}}}\n', encoding="utf-8"), {"B2"})
    case("B2-abp-tsconfig-refs-escape", lambda p: (p / "abp/tsconfig.json").write_text('{"references":[{"path":"../backend"}]}\n', encoding="utf-8"), {"B2"})
    case("B3-abp-unauthorized-dep", lambda p: (p / "abp/packages/protocol/package.json").write_text('{"name":"@agent-bridge/protocol","dependencies":{"lodash":"^4.0.0"}}\n', encoding="utf-8"), {"B3"})
    case("B3-abp-file-dep-escape", lambda p: (p / "abp/packages/protocol/package.json").write_text('{"name":"@agent-bridge/protocol","dependencies":{"@agent-bridge/x":"file:../../../backend"}}\n', encoding="utf-8"), {"B3"})
    case("B4-abp-swift-path-escape", lambda p: (p / "abp/swift/AgentBridgeKit/Package.swift").write_text('let p = Package(dependencies: [.package(path: "../../../apple")])\n', encoding="utf-8"), {"B4"})
    case("B5-abp-md-link-escape", lambda p: (p / "abp/README.md").write_text("[root](../README.md)\n", encoding="utf-8"), {"B5"})
    case("B6-abp-mentions-cove", lambda p: (p / "abp/README.md").write_text("Used by Cove.\n", encoding="utf-8"), {"B6"})
    case("B7-backend-relative-abp-import", lambda p: (p / "backend/src/index.ts").write_text('import x from "../../abp/packages/protocol/src/index.js";\n', encoding="utf-8"), {"B7"})
    case("B7-backend-deep-pkg-import", lambda p: (p / "backend/src/index.ts").write_text('import x from "@agent-bridge/protocol/src/index.js";\n', encoding="utf-8"), {"B7"})
    case("B7-backend-tsconfig-abp-paths", lambda p: (p / "backend/tsconfig.json").write_text('{"compilerOptions":{"paths":{"@agent-bridge/protocol":["../abp/packages/protocol/src/index.ts"]}}}\n', encoding="utf-8"), {"B7"})
    case("B7-apple-deep-abp-path", lambda p: (p / "apple/Package.swift").write_text('let p = Package(dependencies: [.package(path: "../abp/swift/AgentBridgeKit/Sources")])\n', encoding="utf-8"), {"B7"})
    return ok


def main() -> None:
    parser = argparse.ArgumentParser(description="ABP independence and boundary check")
    parser.add_argument("--self-test", action="store_true", help="run the built-in positive/negative self-tests")
    args = parser.parse_args()

    if args.self_test:
        sys.exit(0 if self_test() else 1)

    rep = run_checks(ROOT)
    for err in rep.errors:
        print(err)
    print(f"\ncheck-abp-boundary: {len(rep.errors)} error")
    sys.exit(1 if rep.errors else 0)


if __name__ == "__main__":
    main()
