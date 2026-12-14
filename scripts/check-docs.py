#!/usr/bin/env python3
"""Cove documentation drift and bloat check.

Usage:
  python3 scripts/check-docs.py                                      regular static checks (paths/anchors, commands, versions, line limits, stale items, map.json)
  python3 scripts/check-docs.py --staged [--commit-msg-file PATH]    additionally check that staged code changes update the corresponding docs
  python3 scripts/check-docs.py --git-range BASE..HEAD               CI mode: check code and doc changes stay in step over a commit range
  python3 scripts/check-docs.py --self-test                          run the built-in positive/negative self-tests

Any error exits with code 1. When a code change truly needs no doc update, write `docs: no update needed` in the commit message to skip the mapping check.
"""

from __future__ import annotations

import argparse
import datetime
import json
import re
import subprocess
import sys
import tempfile
import urllib.parse
from functools import lru_cache
from pathlib import Path
from typing import List, Optional, Tuple

ROOT = Path(__file__).resolve().parent.parent

REPO_PATH_PREFIXES = (
    "abp/",
    "docs/",
    "design/",
    "backend/",
    "desktop/",
    "deploy/",
    "apple/",
    "scripts/",
    ".claude/",
    ".github/",
    ".githooks/",
    "vendor/",
)
REPO_ROOT_FILES = {
    "README.md",
    "AGENTS.md",
    "DESIGN.md",
    "BRIEF.md",
    "package.json",
    "biome.json",
    "biome.jsonc",
    "tsconfig.base.json",
}
DATED_ROADMAP_SECTIONS = ("Open questions",)
DOC_EXEMPT_RE = re.compile(r"(?i)\bdocs\s*:\s*no update needed")


def glob_to_regex(pattern: str) -> re.Pattern:
    """Convert a POSIX glob (supporting **, *, ?) into an anchored regex."""
    out = ["^"]
    i, n = 0, len(pattern)
    while i < n:
        if pattern.startswith("**/", i):
            out.append("(?:.+/)?")
            i += 3
        elif pattern.startswith("**", i):
            out.append(".*")
            i += 2
        elif pattern[i] == "*":
            out.append("[^/]*")
            i += 1
        elif pattern[i] == "?":
            out.append("[^/]")
            i += 1
        else:
            out.append(re.escape(pattern[i]))
            i += 1
    out.append("$")
    return re.compile("".join(out))


def match_glob(path: str, pattern: str) -> bool:
    return bool(glob_to_regex(pattern).match(path))


def iter_doc_files(root: Path) -> list[Path]:
    files: list[Path] = []
    for name in ("README.md", "AGENTS.md"):
        p = root / name
        if p.is_file():
            files.append(p)
    for folder in ("docs", "design", ".claude/skills"):
        base = root / folder
        if base.is_dir():
            files.extend(sorted(p for p in base.rglob("*.md") if p.is_file()))
    return sorted(set(files))


def strip_fenced_lines(text: str) -> list[tuple[int, str, bool]]:
    """Return [(lineno, line, in_fence)] for every line."""
    result = []
    in_fence = False
    fence_char = ""
    for lineno, line in enumerate(text.splitlines(), 1):
        m = re.match(r"^\s*(`{3,}|~{3,})", line)
        if m:
            ch = m.group(1)[0]
            if not in_fence:
                in_fence = True
                fence_char = ch
                result.append((lineno, line, True))
                continue
            if ch == fence_char:
                in_fence = False
                fence_char = ""
                result.append((lineno, line, True))
                continue
        result.append((lineno, line, in_fence))
    return result


def slugify_gfm(heading: str) -> str:
    """GitHub Flavored Markdown compatible heading anchor slugifier (supports CJK)."""
    s = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", heading)
    s = s.replace("`", "").replace("*", "").replace("~", "")
    s = s.strip().lower()
    kept = []
    for ch in s:
        if ch.isalnum() or ch in (" ", "-", "_"):
            kept.append(ch)
    return "".join(kept).replace(" ", "-")


def extract_anchors(path: Path) -> set[str]:
    text = path.read_text(encoding="utf-8", errors="replace")
    counts: dict[str, int] = {}
    anchors: set[str] = set()
    for _, line, in_fence in strip_fenced_lines(text):
        if in_fence:
            continue
        m = re.match(r"^#{1,6}\s+(.+?)\s*#*\s*$", line)
        if not m:
            continue
        base = slugify_gfm(m.group(1))
        if not base:
            continue
        n = counts.get(base, 0)
        counts[base] = n + 1
        anchors.add(base if n == 0 else f"{base}-{n}")
    return anchors


class Report:
    def __init__(self) -> None:
        self.items: list[tuple[str, str, str]] = []
        self.notes: list[str] = []

    @property
    def errors(self) -> list[str]:
        return [f"{location}: error {rule} {msg}" for rule, location, msg in self.items]

    def error(self, rule: str, location: str, msg: str) -> None:
        self.items.append((rule, location, msg))

    def note(self, msg: str) -> None:
        self.notes.append(msg)


def check_links_and_paths(root: Path, docs: list[Path], rep: Report) -> None:
    anchor_cache: dict[Path, set[str]] = {}
    link_re = re.compile(r"(?<!!)\[[^\]]*\]\(([^)\s]+)(?:\s+[\"'][^\"']*[\"'])?\)")
    code_re = re.compile(r"`([^`\n]+)`")

    for doc in docs:
        rel_doc = doc.relative_to(root).as_posix()
        text = doc.read_text(encoding="utf-8", errors="replace")
        for lineno, line, in_fence in strip_fenced_lines(text):
            if in_fence:
                continue

            # 1a. Markdown links & anchors
            for m in link_re.finditer(line):
                raw_target = m.group(1).strip()
                if raw_target.startswith(("http://", "https://", "mailto:", "tel:")):
                    continue
                path_part, _, anchor_part = raw_target.partition("#")
                path_part = urllib.parse.unquote(path_part)
                anchor_part = urllib.parse.unquote(anchor_part)

                if path_part == "":
                    target = doc
                elif path_part.startswith("/"):
                    target = (root / path_part.lstrip("/")).resolve()
                else:
                    target = (doc.parent / path_part).resolve()

                try:
                    target.relative_to(root.resolve())
                except ValueError:
                    rep.error("D1", f"{rel_doc}:{lineno}", f"link escapes the repository root: {raw_target}")
                    continue

                if not target.exists():
                    rep.error("D1", f"{rel_doc}:{lineno}", f"link target does not exist: {raw_target}")
                    continue

                if anchor_part:
                    if not target.is_file() or target.suffix != ".md":
                        rep.error("D1", f"{rel_doc}:{lineno}", f"a non-Markdown target cannot have an anchor: {raw_target}")
                        continue
                    if target not in anchor_cache:
                        anchor_cache[target] = extract_anchors(target)
                    if anchor_part.lower() not in anchor_cache[target]:
                        rep.error("D1", f"{rel_doc}:{lineno}", f"anchor #{anchor_part} does not exist in {target.relative_to(root).as_posix()}")

            # 1b. Inline backticked repo paths
            line_no_links = link_re.sub("", line)
            for m in code_re.finditer(line_no_links):
                span = m.group(1).strip()
                if not span or any(ch in span for ch in (" ", "\t", "*", "?", "<", ">", "…", "...", ":", "{", "}")):
                    continue
                if span.startswith(REPO_PATH_PREFIXES) or span in REPO_ROOT_FILES:
                    candidate = root / span.rstrip("/")
                    if not candidate.exists():
                        rep.error("D1", f"{rel_doc}:{lineno}", f"path referenced by the docs does not exist: `{span}`")


def check_commands(root: Path, docs: list[Path], rep: Report) -> None:
    @lru_cache(maxsize=None)
    def scripts(manifest: Path) -> set[str]:
        path = (root / manifest).resolve()
        if root not in path.parents or not path.is_file():
            return set()
        pkg = json.loads(path.read_text(encoding="utf-8"))
        return set(pkg.get("scripts", {}))

    bun_run_re = re.compile(r"\bbun\s+run\s+(?:--cwd\s+([A-Za-z0-9_./-]+)\s+)?([A-Za-z0-9:_-]+)")
    py_script_re = re.compile(r"\bpython3?\s+([A-Za-z0-9_./-]+\.py)\b")
    hooks_re = re.compile(r"\bgit\s+config\s+core\.hooksPath\s+([A-Za-z0-9_./-]+)")

    for doc in docs:
        rel_doc = doc.relative_to(root).as_posix()
        text = doc.read_text(encoding="utf-8", errors="replace")
        for lineno, line in enumerate(text.splitlines(), 1):
            for m in bun_run_re.finditer(line):
                cwd, name = m.groups(default="")
                manifest = Path(cwd) / "package.json"
                if name not in scripts(manifest):
                    rep.error("D2", f"{rel_doc}:{lineno}", f"`{m.group()}` is not defined in {manifest} scripts")
            for m in py_script_re.finditer(line):
                script = m.group(1)
                if not (root / script).is_file():
                    rep.error("D2", f"{rel_doc}:{lineno}", f"referenced Python script does not exist: {script}")
            for m in hooks_re.finditer(line):
                hdir = m.group(1)
                if not (root / hdir).is_dir():
                    rep.error("D2", f"{rel_doc}:{lineno}", f"referenced git hooks directory does not exist: {hdir}")


def major_minor(version_str: str) -> str:
    m = re.search(r"(\d+\.\d+)", version_str)
    return m.group(1) if m else ""


def major_only(version_str: str) -> str:
    m = re.search(r"(\d+)", version_str)
    return m.group(1) if m else ""


def check_versions(root: Path, rep: Report) -> None:
    dev_doc = root / "docs/architecture/development.md"
    if not dev_doc.is_file():
        rep.error("D3", "docs/architecture/development.md", "the version table document is missing")
        return

    doc_versions: dict[str, str] = {}
    for line in dev_doc.read_text(encoding="utf-8").splitlines():
        if not line.startswith("|"):
            continue
        cells = [c.strip() for c in line.strip().strip("|").split("|")]
        if len(cells) >= 2 and cells[0] and not set(cells[0]) <= {"-", " "}:
            doc_versions[cells[0]] = cells[1]

    def need(key: str) -> str:
        val = doc_versions.get(key, "")
        if not val:
            rep.error("D3", "docs/architecture/development.md", f"version table is missing an entry: {key}")
        return val

    doc_bun = major_minor(need("Bun"))
    doc_ts = major_minor(need("TypeScript"))
    doc_biome = major_minor(need("Biome"))
    doc_swift_cell = need("Swift")
    doc_swift_lang = major_only(doc_swift_cell)
    m_tools = re.search(r"swift-tools-version`?\s*(\d+\.\d+)", doc_swift_cell)
    doc_swift_tools = m_tools.group(1) if m_tools else ""
    if not doc_swift_tools:
        rep.error("D3", "docs/architecture/development.md", "the Swift version entry is missing swift-tools-version")
    doc_os = major_only(need("macOS / iOS minimum version"))
    doc_pg = major_only(need("PostgreSQL"))
    doc_node = major_only(need("Node"))

    pkg_path = root / "package.json"
    if pkg_path.is_file():
        pkg = json.loads(pkg_path.read_text(encoding="utf-8"))
        dev_deps = pkg.get("devDependencies", {})
        for label, dep, expected in (
            ("Bun", "@types/bun", doc_bun),
            ("TypeScript", "typescript", doc_ts),
            ("Biome", "@biomejs/biome", doc_biome),
        ):
            actual = major_minor(str(dev_deps.get(dep, "")))
            if expected and actual != expected:
                rep.error("D3", "package.json", f"{label} version mismatch: docs say {expected}, package.json({dep}) says {actual or 'missing'}")

    ci_path = root / ".github/workflows/ci.yml"
    if ci_path.is_file() and doc_bun:
        m = re.search(r'bun-version:\s*["\']?(\d+\.\d+)', ci_path.read_text(encoding="utf-8"))
        if m and m.group(1) != doc_bun:
            rep.error("D3", ".github/workflows/ci.yml", f"Bun version mismatch: docs say {doc_bun}, CI says {m.group(1)}")

    check_service_versions(root, doc_pg, doc_node, rep)

    desktop_min = need("Desktop macOS minimum version")
    release = root / "scripts/release/common.ts"
    release_text = release.read_text(encoding="utf-8") if release.is_file() else ""
    desktop_match = re.search(r'^export const MIN_MACOS\s*=\s*"(\d+\.\d+)"', release_text, re.MULTILINE)
    actual_min = desktop_match.group(1) if desktop_match else ""
    if not actual_min or actual_min != desktop_min:
        rep.error("D3", "scripts/release/common.ts", f"desktop minimum macOS mismatch: docs say {desktop_min}, MIN_MACOS is {actual_min or 'missing'}")

    pkg_swift = root / "apple/Package.swift"
    if pkg_swift.is_file():
        stext = pkg_swift.read_text(encoding="utf-8")
        m_tv = re.search(r"swift-tools-version:\s*(\d+\.\d+)", stext)
        actual_tv = m_tv.group(1) if m_tv else ""
        if doc_swift_tools and actual_tv != doc_swift_tools:
            rep.error("D3", "apple/Package.swift", f"swift-tools-version mismatch: docs say {doc_swift_tools}, Package.swift says {actual_tv or 'missing'}")
        for plat in ("macOS", "iOS"):
            m_p = re.search(rf'\.{plat}\("(\d+)(?:\.\d+)?"\)', stext)
            actual_p = m_p.group(1) if m_p else ""
            if plat == "macOS" and not m_p:
                continue  # Package.swift keeps macOS only as the host for `swift test`; only iOS is required
            if doc_os and actual_p != doc_os:
                rep.error("D3", "apple/Package.swift", f"{plat} minimum version mismatch: docs say {doc_os}, Package.swift says {actual_p or 'missing'}")

    proj_yml = root / "apple/project.yml"
    if proj_yml.is_file():
        ytext = proj_yml.read_text(encoding="utf-8")
        for plat in ("iOS", "macOS"):
            m_y = re.search(rf'{plat}:\s*["\']?(\d+)(?:\.\d+)?["\']?', ytext)
            actual_y = m_y.group(1) if m_y else ""
            if plat == "macOS" and not m_y:
                continue
            if doc_os and actual_y != doc_os:
                rep.error("D3", "apple/project.yml", f"{plat} deploymentTarget mismatch: docs say {doc_os}, project.yml says {actual_y or 'missing'}")
        m_sw = re.search(r'SWIFT_VERSION:\s*["\']?(\d+)(?:\.\d+)?["\']?', ytext)
        actual_sw = m_sw.group(1) if m_sw else ""
        if doc_swift_lang and actual_sw != doc_swift_lang:
            rep.error("D3", "apple/project.yml", f"SWIFT_VERSION mismatch: docs say {doc_swift_lang}, project.yml says {actual_sw or 'missing'}")


PG_RES = (re.compile(r"\bpostgres:(\d+)"), re.compile(r"\bPostgres(?:QL)?\s+(\d+)\b"))
NODE_RE = re.compile(r"""node-version:\s*["']?(\d+)""")


def check_service_versions(root: Path, doc_pg: str, doc_node: str, rep: Report) -> None:
    """PostgreSQL in Cove's docs, CI and deploy files, and Node in CI, match the version table."""
    # decisions.md also names the versions that were turned down, so it is not compared.
    docs = [p for p in sorted((root / "docs").rglob("*.md")) if p.relative_to(root).as_posix() != "docs/decisions.md"]
    files = [*docs, root / "README.md", *sorted((root / ".github/workflows").glob("*.y*ml"))]
    files += sorted(p for p in (root / "deploy").rglob("*") if p.is_file()) if (root / "deploy").is_dir() else []
    for path in files:
        if not path.is_file():
            continue
        r = path.relative_to(root).as_posix()
        for n, line in enumerate(path.read_text(encoding="utf-8", errors="replace").splitlines(), 1):
            for rx in PG_RES:
                for m in rx.finditer(line):
                    if doc_pg and m.group(1) != doc_pg:
                        rep.error("D3", f"{r}:{n}", f"PostgreSQL version mismatch: the version table says {doc_pg}, this says {m.group(1)}")
            if path.suffix in {".yml", ".yaml"}:
                for m in NODE_RE.finditer(line):
                    if doc_node and m.group(1) != doc_node:
                        rep.error("D3", f"{r}:{n}", f"Node version mismatch: the version table says {doc_node}, CI says {m.group(1)}")


def load_map(root: Path, rep: Report) -> dict:
    map_path = root / "docs/map.json"
    if not map_path.is_file():
        rep.error("D4", "docs/map.json", "the code-to-doc mapping docs/map.json is missing")
        return {}
    data = json.loads(map_path.read_text(encoding="utf-8"))
    for idx, entry in enumerate(data.get("mappings", [])):
        for doc_rel in entry.get("docs", []):
            if not (root / doc_rel).exists():
                rep.error("D4", "docs/map.json", f"document in mappings[{idx}] does not exist: {doc_rel}")
    return data


def check_mapping(changed_files: list[str], commit_msg: str, map_data: dict, rep: Report) -> None:
    if not changed_files:
        return
    if DOC_EXEMPT_RE.search(commit_msg or ""):
        rep.note("D4 skipped: the commit message contains `docs: no update needed`")
        return
    changed_set = set(changed_files)
    for entry in map_data.get("mappings", []):
        code_globs = entry.get("code", [])
        expected_docs = entry.get("docs", [])
        hit_code = [f for f in changed_files if any(match_glob(f, g) for g in code_globs)]
        if not hit_code:
            continue
        if not any(d in changed_set for d in expected_docs):
            rep.error(
                "D4",
                ", ".join(hit_code[:3]) + ("..." if len(hit_code) > 3 else ""),
                f"code changed without updating the matching docs (at least one of these: {', '.join(expected_docs)}; if no update is needed, write `docs: no update needed` in the commit message)",
            )


def check_limits_and_staleness(
    root: Path,
    docs: list[Path],
    map_data: dict,
    today: datetime.date,
    max_age_days: int,
    rep: Report,
) -> None:
    limits = map_data.get("limits", [])
    for doc in docs:
        rel = doc.relative_to(root).as_posix()
        lines = doc.read_text(encoding="utf-8", errors="replace").splitlines()
        for rule in limits:
            if match_glob(rel, rule["pattern"]):
                max_lines = int(rule["max_lines"])
                if len(lines) > max_lines:
                    rep.error("D5", rel, f"line limit exceeded: {len(lines)} lines > limit {max_lines} (clean up stale content or split the document)")
                break

    roadmap_path = root / "docs/roadmap.md"
    if not roadmap_path.is_file():
        return
    current_section = ""
    for lineno, line, in_fence in strip_fenced_lines(roadmap_path.read_text(encoding="utf-8")):
        if in_fence:
            continue
        m_h = re.match(r"^##\s+(.+?)\s*$", line)
        if m_h:
            current_section = m_h.group(1)
            continue
        if not any(current_section.startswith(sec) for sec in DATED_ROADMAP_SECTIONS):
            continue
        if not re.match(r"^\s*-\s+", line):
            continue
        m_date = re.match(r"^\s*-\s+\[(\d{4}-\d{2}-\d{2})\]", line)
        if not m_date:
            rep.error("D5", f"docs/roadmap.md:{lineno}", "open question without a date: start it with `- [YYYY-MM-DD]`")
            continue
        try:
            item_date = datetime.date.fromisoformat(m_date.group(1))
        except ValueError:
            rep.error("D5", f"docs/roadmap.md:{lineno}", f"invalid date: {m_date.group(1)}")
            continue
        age = (today - item_date).days
        if age > max_age_days:
            rep.error(
                "D5",
                f"docs/roadmap.md:{lineno}",
                f"open question not reviewed for over {max_age_days} days ({item_date.isoformat()}, {age} days ago): check it still holds, then update the date or remove it",
            )


def git_output(root: Path, args: list[str]) -> str:
    proc = subprocess.run(["git", *args], cwd=root, capture_output=True, text=True, check=False)
    if proc.returncode != 0:
        return ""
    return proc.stdout


Commit = Tuple[str, List[str], str, Optional[dict]]  # typing aliases: CI's and Xcode's Python 3.9 evaluate this line


def commits_in_range(root: Path, git_range: str) -> list[Commit]:
    """(short sha, changed files, message, docs/map.json as of that commit) for every non-merge commit, oldest first."""
    commits: list[Commit] = []
    for sha in git_output(root, ["rev-list", "--reverse", "--no-merges", git_range]).split():
        files = git_output(root, ["diff-tree", "--no-commit-id", "--name-only", "-r", "--root", "--diff-filter=ACMRD", sha]).split("\n")
        msg = git_output(root, ["log", "-1", "--format=%B", sha])
        map_text = git_output(root, ["show", f"{sha}:docs/map.json"])
        commits.append((sha[:8], [f.strip() for f in files if f.strip()], msg, json.loads(map_text) if map_text else None))
    return commits


def run_checks(
    root: Path,
    *,
    changed_files: list[str] | None = None,
    commit_msg: str = "",
    commits: list[Commit] | None = None,
    today: datetime.date | None = None,
    max_age_override: int | None = None,
) -> Report:
    root = root.resolve()
    rep = Report()
    docs = iter_doc_files(root)
    map_data = load_map(root, rep)
    max_age = max_age_override if max_age_override is not None else int(map_data.get("stale_days", 30))
    now_date = today or datetime.date.today()

    check_links_and_paths(root, docs, rep)
    check_commands(root, docs, rep)
    check_versions(root, rep)
    if changed_files is not None:
        check_mapping(changed_files, commit_msg, map_data, rep)
    for sha, files, msg, commit_map in commits or []:
        # Each commit keeps code and docs in step on its own, by the mapping it was committed with:
        # one `docs: no update needed` does not cover the rest of a PR.
        sub = Report()
        check_mapping(files, msg, commit_map if commit_map is not None else map_data, sub)
        for rule, location, text in sub.items:
            rep.error(rule, f"{sha} {location}", text)
    check_limits_and_staleness(root, docs, map_data, now_date, max_age, rep)
    return rep


def build_minimal_repo(tmp: Path) -> None:
    (tmp / "docs/architecture").mkdir(parents=True)
    (tmp / "desktop").mkdir()
    (tmp / "desktop/package.json").write_text('{"scripts":{"build":"electron-vite build"}}', encoding="utf-8")
    (tmp / "apple").mkdir(parents=True)
    (tmp / "scripts/release").mkdir(parents=True)
    (tmp / "scripts/release/common.ts").write_text('export const MIN_MACOS = "26.0";\n', encoding="utf-8")
    (tmp / ".githooks").mkdir(parents=True)
    (tmp / ".github/workflows").mkdir(parents=True)
    (tmp / "backend/src/node").mkdir(parents=True)

    (tmp / "package.json").write_text(
        json.dumps(
            {
                "scripts": {"test": "bun test", "check": "echo ok"},
                "devDependencies": {"@types/bun": "^1.4.5", "typescript": "^7.0.2", "@biomejs/biome": "^2.6.10"},
            }
        ),
        encoding="utf-8",
    )
    (tmp / ".github/workflows/ci.yml").write_text('bun-version: "1.4"\nnode-version: "26"\n', encoding="utf-8")
    (tmp / "apple/Package.swift").write_text('// swift-tools-version:6.2\n.macOS("26.0")\n.iOS("26.0")\n', encoding="utf-8")
    (tmp / "apple/project.yml").write_text('iOS: "26.0"\nmacOS: "26.0"\nSWIFT_VERSION: "6.0"\n', encoding="utf-8")
    (tmp / "scripts/check-docs.py").write_text("# stub\n", encoding="utf-8")
    (tmp / "backend/src/node/index.ts").write_text("export {};\n", encoding="utf-8")
    (tmp / "docs/map.json").write_text(
        json.dumps(
            {
                "stale_days": 30,
                "limits": [{"pattern": "docs/roadmap.md", "max_lines": 15}],
                "mappings": [{"code": ["backend/src/node/**"], "docs": ["docs/architecture/development.md"]}],
            }
        ),
        encoding="utf-8",
    )
    (tmp / "README.md").write_text(
        "# Cove\n\nSee [development](docs/architecture/development.md#tech-stack-and-version-table).\n`bun run test`\n`python3 scripts/check-docs.py`\n`git config core.hooksPath .githooks`\n",
        encoding="utf-8",
    )
    (tmp / "docs/architecture/development.md").write_text(
        "# Development\n\n## Tech stack and version table\n\n| Component | Version |\n|---|---|\n| Bun | 1.4 |\n| TypeScript | 7.0 |\n| Swift | 6 (`swift-tools-version` 6.2) |\n| macOS / iOS minimum version | 26 |\n| Desktop macOS minimum version | 26.0 |\n| Biome | 2.6 |\n| PostgreSQL | 18 |\n| Node | 26 (LTS) |\n\nProduction deployment uses `postgres:18`.\n",
        encoding="utf-8",
    )
    (tmp / "docs/roadmap.md").write_text("# Roadmap\n\n## Open questions\n\n- [2026-12-01] Example\n", encoding="utf-8")


def self_test() -> bool:
    ok = True
    today = datetime.date(2026, 12, 5)

    def case(name: str, mutate, expect_rules: set[str], *, changed=None, msg="") -> None:
        nonlocal ok
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            build_minimal_repo(tmp)
            mutate(tmp)
            rep = run_checks(tmp, changed_files=changed, commit_msg=msg, today=today)
            got_rules = {line.split(" error ", 1)[1].split(" ", 1)[0] for line in rep.errors}
            passed = got_rules == expect_rules
            print(f"{'PASS' if passed else 'FAIL'} {name}" + ("" if passed else f" (expect={sorted(expect_rules)}, got={sorted(got_rules)}, errors={rep.errors})"))
            if not passed:
                ok = False

    case("baseline-clean", lambda _: None, set())
    case("D1-broken-md-link", lambda p: (p / "README.md").write_text("[x](docs/nope.md)\n", encoding="utf-8"), {"D1"})
    case("D1-broken-anchor", lambda p: (p / "README.md").write_text("[x](docs/architecture/development.md#missing)\n", encoding="utf-8"), {"D1"})
    case("D1-broken-inline-path", lambda p: (p / "README.md").write_text("see `docs/gone.md`\n", encoding="utf-8"), {"D1"})
    case("D1-missing-desktop", lambda p: (p / "README.md").write_text("see `desktop/src/main/index.ts`\n", encoding="utf-8"), {"D1"})
    case("D1-missing-deploy", lambda p: (p / "README.md").write_text("see `deploy/docker/Dockerfile`\n", encoding="utf-8"), {"D1"})
    case("D2-unknown-bun-script", lambda p: (p / "README.md").write_text("`bun run nope`\n", encoding="utf-8"), {"D2"})
    case("D2-workspace-script", lambda p: (p / "README.md").write_text("`bun run --cwd desktop build`\n", encoding="utf-8"), set())
    case("D2-root-only-script", lambda p: (p / "README.md").write_text("`bun run --cwd desktop test`\n", encoding="utf-8"), {"D2"})
    case("D2-missing-package", lambda p: (p / "README.md").write_text("`bun run --cwd missing test`\n", encoding="utf-8"), {"D2"})
    case("D2-missing-py-script", lambda p: (p / "README.md").write_text("`python3 scripts/nope.py`\n", encoding="utf-8"), {"D2"})
    case("D3-version-mismatch", lambda p: (p / "apple/Package.swift").write_text('// swift-tools-version:6.1\n.macOS("26.0")\n.iOS("26.0")\n', encoding="utf-8"), {"D3"})
    case("D3-postgres-mismatch", lambda p: (p / "docs/architecture/db.md").write_text("# Database\n\nCI runs `postgres:17`.\n", encoding="utf-8"), {"D3"})
    case("D3-postgres-prose-mismatch", lambda p: (p / "docs/architecture/db.md").write_text("# Database\n\nReal Postgres 16 is the reference.\n", encoding="utf-8"), {"D3"})
    case("D3-decisions-may-name-rejected", lambda p: (p / "docs/decisions.md").write_text("# Decisions\n\nDo not chase new versions (Postgres 19).\n", encoding="utf-8"), set())
    case("D3-node-mismatch", lambda p: (p / ".github/workflows/ci.yml").write_text('bun-version: "1.4"\nnode-version: "24"\n', encoding="utf-8"), {"D3"})
    case("D3-desktop-macos-mismatch", lambda p: (p / "scripts/release/common.ts").write_text('export const MIN_MACOS = "26.1";\n', encoding="utf-8"), {"D3"})
    case("D3-desktop-macos-missing", lambda p: (p / "scripts/release/common.ts").write_text("", encoding="utf-8"), {"D3"})
    case("D3-macos-optional", lambda p: ((p / "apple/Package.swift").write_text('// swift-tools-version:6.2\n.iOS("26.0")\n', encoding="utf-8"), (p / "apple/project.yml").write_text('iOS: "26.0"\nSWIFT_VERSION: "6.0"\n', encoding="utf-8")), set())
    case("D3-ios-required", lambda p: (p / "apple/Package.swift").write_text('// swift-tools-version:6.2\n.macOS("26.0")\n', encoding="utf-8"), {"D3"})
    case("D4-code-without-doc", lambda _: None, {"D4"}, changed=["backend/src/node/index.ts"], msg="feat(node): test")
    case("D4-code-with-doc", lambda _: None, set(), changed=["backend/src/node/index.ts", "docs/architecture/development.md"], msg="feat(node): test")
    case("D4-code-with-exempt", lambda _: None, set(), changed=["backend/src/node/index.ts"], msg="refactor(node): internal tidy-up\n\ndocs: no update needed")
    case("D5-line-limit", lambda p: (p / "docs/roadmap.md").write_text("\n".join(["x"] * 20) + "\n", encoding="utf-8"), {"D5"})
    case("D5-missing-date", lambda p: (p / "docs/roadmap.md").write_text("# Roadmap\n\n## Open questions\n\n- No date\n", encoding="utf-8"), {"D5"})
    case("D5-stale-item", lambda p: (p / "docs/roadmap.md").write_text("# Roadmap\n\n## Open questions\n\n- [2026-10-01] Stale\n", encoding="utf-8"), {"D5"})
    ok = self_test_git_range() and ok
    return ok


def self_test_git_range() -> bool:
    """A real git history: one exempt commit must not cover a later commit that changes code without docs."""
    with tempfile.TemporaryDirectory() as td:
        tmp = Path(td)
        build_minimal_repo(tmp)
        git = ["git", "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false"]

        def commit(msg: str, path: str, text: str) -> None:
            (tmp / path).write_text(text, encoding="utf-8")
            subprocess.run([*git, "add", "-A"], cwd=tmp, check=True, capture_output=True)
            subprocess.run([*git, "commit", "-q", "-m", msg], cwd=tmp, check=True, capture_output=True)

        subprocess.run(["git", "init", "-q"], cwd=tmp, check=True)
        commit("base", "backend/src/node/index.ts", "export {};\n")
        commit("refactor(node): a\n\ndocs: no update needed", "backend/src/node/index.ts", "export const a = 1;\n")
        commit("feat(node): b", "backend/src/node/index.ts", "export const a = 2;\n")
        commits = commits_in_range(tmp, "HEAD~2..HEAD")
        rep = run_checks(tmp, commits=commits, today=datetime.date(2026, 12, 5))
        flagged = {line.split(" ", 1)[0] for line in rep.errors if " error D4 " in line}
        passed = len(commits) == 2 and flagged == {commits[1][0]}
        print(f"{'PASS' if passed else 'FAIL'} D4-per-commit-exemption" + ("" if passed else f" (commits={commits}, errors={rep.errors})"))
        return passed


def main() -> None:
    parser = argparse.ArgumentParser(description="Cove documentation drift and bloat check")
    parser.add_argument("--self-test", action="store_true", help="run the built-in positive/negative self-tests")
    parser.add_argument("--staged", action="store_true", help="check the staged code-to-doc mapping")
    parser.add_argument("--git-range", help="check the code-to-doc mapping over a git range (e.g. origin/main..HEAD)")
    parser.add_argument("--commit-msg-file", help="path to the commit message file (for the commit-msg hook)")
    parser.add_argument("--commit-msg", default="", help="pass the commit message text directly")
    parser.add_argument("--today", help="override today's date, YYYY-MM-DD (for tests)")
    parser.add_argument("--max-age-days", type=int, help="override the age (days) after which a roadmap open question is stale")
    args = parser.parse_args()

    if args.self_test:
        sys.exit(0 if self_test() else 1)

    changed_files: list[str] | None = None
    commit_msg = args.commit_msg
    if args.commit_msg_file:
        commit_msg = Path(args.commit_msg_file).read_text(encoding="utf-8", errors="replace")

    if args.staged:
        out = git_output(ROOT, ["diff", "--cached", "--name-only", "--diff-filter=ACMRD"])
        changed_files = [line.strip() for line in out.splitlines() if line.strip()]
    commits = commits_in_range(ROOT, args.git_range) if args.git_range else None

    today = datetime.date.fromisoformat(args.today) if args.today else None
    rep = run_checks(
        ROOT,
        changed_files=changed_files,
        commit_msg=commit_msg,
        commits=commits,
        today=today,
        max_age_override=args.max_age_days,
    )
    for note in rep.notes:
        print(note)
    for err in rep.errors:
        print(err)
    print(f"\ncheck-docs: {len(rep.errors)} error")
    sys.exit(1 if rep.errors else 0)


if __name__ == "__main__":
    main()
