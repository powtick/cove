#!/usr/bin/env python3
"""Cove generated-artifact check (rule table in docs/architecture/checks.md).

Every generated artifact is registered in scripts/generated.json; each entry gives the name, sources (globs), the
generator and the check command (an argument array, not a shell string), and the output files. An output ending in `/`
is a directory: the generator owns every file in it (artifacts with one file per type are registered this way).
Regenerate after changing a generator's source; CI runs the check command to confirm the committed outputs match the sources.

  G1  The registry is well-formed: each entry has name, sources, generate, check, outputs; commands are argument arrays; outputs aren't registered twice.
  G2  Every output file exists and has the `@generated` marker within its first 5 lines (the String Catalog checks the first 10 lines).
  G3  The check command passes: outputs match the sources (each generator implements `--check` and exits non-zero when stale).
  G4  Every file under product code (backend/, desktop/, apple/) with the `@generated` marker is registered.

Registered outputs are exempt from the check-code C1 line limit. An entry may list some of its outputs under `vendored`:
third-party bundles copied verbatim (the iPhone's Mermaid), which check-code also leaves out of C6 and C9 only.

Usage:
  python3 scripts/check-generated.py               check the current repository
  python3 scripts/check-generated.py --self-test   run the built-in positive/negative self-tests
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
REGISTRY = "scripts/generated.json"
MARKER = "@generated"
PRODUCT_ROOTS = ("backend", "desktop", "apple")
SKIP_DIRS = {".git", "node_modules", "dist", "out", ".build", ".swiftpm", "DerivedData", "__pycache__", ".vite"}
TEXT_SUFFIXES = {".ts", ".tsx", ".js", ".mjs", ".swift", ".json", ".xcstrings", ".css", ".md"}
REQUIRED = ("name", "sources", "generate", "check", "outputs")


def load_registry(root: Path) -> list[dict]:
    path = root / REGISTRY
    if not path.is_file():
        return []
    return json.loads(path.read_text(encoding="utf-8")).get("generators", [])


def expand(root: Path, out: str) -> list[str]:
    """Files of one output: itself, or every file under a directory output (ending in `/`)."""
    if not out.endswith("/"):
        return [out]
    base = root / out
    return sorted(p.relative_to(root).as_posix() for p in base.rglob("*") if p.is_file()) if base.is_dir() else []


def registered_outputs(root: Path) -> set[str]:
    """Paths of every registered output file (check-code C1 reads this too)."""
    return {f for entry in load_registry(root) for out in entry.get("outputs", []) if isinstance(out, str) for f in expand(root, out)}


def header_lines(path: Path) -> int:
    # String Catalogs carry the marker inside the first entry, below the top-level metadata.
    return 10 if path.suffix == ".xcstrings" else 5


def has_marker(path: Path) -> bool:
    try:
        with path.open(encoding="utf-8", errors="replace") as f:
            return any(MARKER in next(f, "") for _ in range(header_lines(path)))
    except OSError:
        return False


def is_argv(value: object) -> bool:
    return isinstance(value, list) and bool(value) and all(isinstance(a, str) and a for a in value)


def run_checks(root: Path, run_commands: bool = True) -> list[str]:
    errors: list[str] = []
    seen: dict[str, str] = {}
    for i, entry in enumerate(load_registry(root), 1):
        name = entry.get("name", f"#{i}") if isinstance(entry, dict) else f"#{i}"
        if not isinstance(entry, dict) or any(k not in entry for k in REQUIRED):
            errors.append(f"{REGISTRY}: error G1 {name} is missing fields: it needs {', '.join(REQUIRED)}")
            continue
        for key in ("generate", "check"):
            if not is_argv(entry[key]):
                errors.append(f"{REGISTRY}: error G1 {name}'s {key} must be an argument array (not a shell string)")
        if not entry["outputs"] or not entry["sources"]:
            errors.append(f"{REGISTRY}: error G1 {name}'s sources and outputs must not be empty")
        vendored = entry.get("vendored", [])
        if not isinstance(vendored, list) or any(v not in entry["outputs"] or v.endswith("/") for v in vendored):
            errors.append(f"{REGISTRY}: error G1 {name}'s vendored must list files among its own outputs")
        for out in entry["outputs"]:
            files = expand(root, out)
            if not files:
                errors.append(f"{out}: error G2 registered artifact does not exist: run {' '.join(entry['generate'])}")
            for f in files:
                if f in seen:
                    errors.append(f"{REGISTRY}: error G1 {f} is registered in both {seen[f]} and {name}")
                seen[f] = name
                path = root / f
                if not path.is_file():
                    errors.append(f"{f}: error G2 registered artifact does not exist: run {' '.join(entry['generate'])}")
                elif not has_marker(path):
                    errors.append(f"{f}: error G2 the artifact needs the `{MARKER}` marker within its first {header_lines(path)} lines")
        if run_commands and is_argv(entry["check"]):
            proc = subprocess.run(entry["check"], cwd=root, capture_output=True, text=True)
            if proc.returncode != 0:
                detail = (proc.stdout + proc.stderr).strip().splitlines()[-1:] or [""]
                errors.append(f"{REGISTRY}: error G3 {name}'s artifact is stale: run {' '.join(entry['generate'])} ({detail[0]})")
    for top in PRODUCT_ROOTS:
        base = root / top
        if not base.exists():
            continue
        for path in sorted(base.rglob("*")):
            if any(part in SKIP_DIRS for part in path.relative_to(root).parts) or not path.is_file() or path.suffix not in TEXT_SUFFIXES:
                continue
            r = path.relative_to(root).as_posix()
            if r not in seen and has_marker(path):
                errors.append(f"{r}: error G4 marked `{MARKER}` but not registered: add its source and generator to {REGISTRY}")
    return errors


# ---------------------------------------------------------------- self-test

TOY_GENERATOR = '''import sys
from pathlib import Path
src = Path("design/tokens.txt").read_text()
out = "// @generated by scripts/gen-toy.py from design/tokens.txt; do not edit\\n" + "".join(f"export const {l} = 1;\\n" for l in src.split())
target = Path("desktop/src/tokens.ts")
if "--check" in sys.argv:
    sys.exit(0 if target.is_file() and target.read_text() == out else "desktop/src/tokens.ts is stale")
target.parent.mkdir(parents=True, exist_ok=True)
target.write_text(out)
'''

TOY_ENTRY = {
    "name": "toy-tokens",
    "sources": ["design/tokens.txt"],
    "generate": ["python3", "scripts/gen-toy.py"],
    "check": ["python3", "scripts/gen-toy.py", "--check"],
    "outputs": ["desktop/src/tokens.ts"],
}


def build_repo(tmp: Path, entries: list[dict]) -> None:
    (tmp / "scripts").mkdir(parents=True, exist_ok=True)
    (tmp / "design").mkdir(parents=True, exist_ok=True)
    (tmp / "scripts/gen-toy.py").write_text(TOY_GENERATOR, encoding="utf-8")
    (tmp / "design/tokens.txt").write_text("accent\nsurface\n", encoding="utf-8")
    (tmp / REGISTRY).write_text(json.dumps({"generators": entries}), encoding="utf-8")
    subprocess.run([sys.executable, "scripts/gen-toy.py"], cwd=tmp, check=True)


def self_test() -> bool:
    ok = True

    def case(name: str, entries: list[dict], mutate, expect: set[str]) -> None:
        nonlocal ok
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            build_repo(tmp, entries)
            mutate(tmp)
            errors = run_checks(tmp)
            got = {e.split(" error ", 1)[1].split(" ", 1)[0] for e in errors}
            passed = got == expect
            print(f"{'PASS' if passed else 'FAIL'} {name}" + ("" if passed else f" (expect={sorted(expect)}, got={sorted(got)}, errors={errors})"))
            ok = ok and passed

    def write(path: str, text: str):
        return lambda tmp: (tmp / path).parent.mkdir(parents=True, exist_ok=True) or (tmp / path).write_text(text, encoding="utf-8")

    case("fresh", [TOY_ENTRY], lambda _: None, set())
    case("empty-registry", [], lambda tmp: (tmp / "desktop/src/tokens.ts").unlink(), set())
    case("stale-output", [TOY_ENTRY], write("design/tokens.txt", "accent\nsurface\nborder\n"), {"G3"})
    case("hand-edited-output", [TOY_ENTRY], write("desktop/src/tokens.ts", "// @generated\nexport const accent = 2;\n"), {"G3"})
    case("missing-output", [TOY_ENTRY], lambda tmp: (tmp / "desktop/src/tokens.ts").unlink(), {"G2", "G3"})
    case("output-without-marker", [{**TOY_ENTRY, "check": ["python3", "-c", "pass"]}], write("desktop/src/tokens.ts", "export const accent = 1;\n"), {"G2"})
    case("shell-string-command", [{**TOY_ENTRY, "check": "python3 scripts/gen-toy.py --check"}], lambda _: None, {"G1"})
    # An entry that is not well-formed registers nothing, so its output also shows up as unregistered.
    case("missing-field", [{k: v for k, v in TOY_ENTRY.items() if k != "sources"}], lambda _: None, {"G1", "G4"})
    case("output-registered-twice", [TOY_ENTRY, {**TOY_ENTRY, "name": "again"}], lambda _: None, {"G1"})
    case("vendored-among-outputs", [{**TOY_ENTRY, "vendored": list(TOY_ENTRY["outputs"])}], lambda _: None, set())
    case("vendored-not-an-output", [{**TOY_ENTRY, "vendored": ["desktop/src/other.js"]}], lambda _: None, {"G1"})
    case("unregistered-marker", [TOY_ENTRY], write("backend/src/hub/schema.ts", "// @generated by hand\nexport const a = 1;\n"), {"G4"})
    catalog_path = "apple/App/Localizable.xcstrings"
    catalog_entry = {**TOY_ENTRY, "name": "toy-catalog", "check": ["python3", "-c", "pass"], "outputs": [catalog_path]}
    catalog = json.dumps({"sourceLanguage": "en", "version": "1.0", "strings": {"Name": {"comment": "@generated"}}}, indent=2)
    case("catalog-marker-line-six", [TOY_ENTRY, catalog_entry], write(catalog_path, catalog), set())
    case("unregistered-catalog", [TOY_ENTRY], write(catalog_path, catalog), {"G4"})
    case("source-marker-line-six", [{**TOY_ENTRY, "check": ["python3", "-c", "pass"]}], write("desktop/src/tokens.ts", "\n" * 5 + "// @generated\n"), {"G2"})
    case("unregistered-marker-outside-product-ok", [TOY_ENTRY], write("design/notes.md", "@generated elsewhere\n"), set())
    dir_entry = {**TOY_ENTRY, "name": "toy-dir", "check": ["python3", "-c", "pass"], "outputs": ["apple/Gen/"]}
    marked = write("apple/Gen/A.swift", "// @generated by toy\nstruct A {}\n")
    case("directory-output", [TOY_ENTRY, dir_entry], marked, set())
    case("directory-output-missing", [TOY_ENTRY, dir_entry], lambda _: None, {"G2"})
    case(
        "directory-output-file-without-marker",
        [TOY_ENTRY, dir_entry],
        lambda tmp: (marked(tmp), write("apple/Gen/B.swift", "struct B {}\n")(tmp)),
        {"G2"},
    )
    case("directory-output-covers-marked-files", [TOY_ENTRY, dir_entry], lambda tmp: (marked(tmp), write("apple/Gen/Sub/C.swift", "// @generated\n")(tmp)), set())
    return ok


def main() -> None:
    parser = argparse.ArgumentParser(description="Cove generated-artifact check")
    parser.add_argument("--self-test", action="store_true", help="run the built-in positive/negative self-tests")
    args = parser.parse_args()
    if args.self_test:
        sys.exit(0 if self_test() else 1)
    errors = run_checks(ROOT)
    for line in errors:
        print(line)
    if errors:
        print(f"\ncheck-generated: {len(errors)} error")
        sys.exit(1)
    print(f"check-generated: ok ({len(load_registry(ROOT))} generators)")


if __name__ == "__main__":
    main()
