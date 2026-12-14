"""Render both user LaunchAgents and reconcile only Cove's hc job."""
import argparse
import os
import re
import shutil
import subprocess
import sys
import tempfile
from html import escape
from pathlib import Path

HERE = Path(__file__).parent
HC_LABEL = "com.cove.hc"
HC_MARKER = "<!-- Managed by Cove: hc LaunchAgent -->"


def render(template, values):
    return re.sub(r"__([A-Z_]+)__", lambda match: escape(values[match[1]]), template)


def write_plist(path, template, values):
    text = render((HERE / template).read_text(encoding="utf-8"), values)
    if path.exists() and path.read_text(encoding="utf-8") == text:
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=path.parent) as directory:
        tmp = Path(directory) / path.name
        tmp.write_text(text, encoding="utf-8")
        subprocess.run(["plutil", "-lint", str(tmp)], check=True, stdout=subprocess.DEVNULL)
        tmp.chmod(0o644)
        tmp.replace(path)


def reconcile_hc(home, service_path, remove, no_start, require_hc):
    path = Path(home) / "Library/LaunchAgents" / (HC_LABEL + ".plist")
    domain = f"gui/{os.getuid()}"
    target = f"{domain}/{HC_LABEL}"
    if path.is_symlink() or (path.exists() and HC_MARKER.encode() not in path.read_bytes()):
        print(f"cove: leaving unmanaged {path} alone", file=sys.stderr)
        return
    quiet = {"stdout": subprocess.DEVNULL, "stderr": subprocess.DEVNULL}
    if remove:
        if path.exists():
            subprocess.run(["launchctl", "bootout", target], **quiet)
            path.unlink()
        return
    binary = shutil.which("hc", path=service_path) or shutil.which("hc")
    if not binary:
        print("cove: hc not found, run cove node service install after installing hc", file=sys.stderr)
        if require_hc:
            raise SystemExit(1)
        return
    write_plist(path, HC_LABEL + ".plist.template", {
        "LABEL": HC_LABEL, "HC_BIN": os.path.abspath(binary), "HOME": home, "PATH": service_path,
    })
    if no_start or subprocess.run(["launchctl", "print", target], **quiet).returncode == 0:
        return
    # Never boot out or force-restart a running hc on a node upgrade.
    subprocess.run(["launchctl", "enable", target], check=True)
    subprocess.run(["launchctl", "bootstrap", domain, str(path)], check=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--home", required=True)
    parser.add_argument("--path", default=os.environ.get("PATH", ""))
    parser.add_argument("--node", nargs=5, metavar=("PLIST", "LABEL", "BIN", "STATE", "LOGS"))
    parser.add_argument("--no-start", action="store_true")
    parser.add_argument("--remove-hc", action="store_true")
    parser.add_argument("--require-hc", action="store_true")
    args = parser.parse_args()
    if args.node:
        plist, label, binary, state, logs = args.node
        write_plist(Path(plist), "com.cove.node.plist.template", {
            "LABEL": label, "COVE_BIN": binary, "NODE_DIR": state, "LOG_DIR": logs,
            "HOME": args.home, "PATH": args.path, "CODEX_HOME": os.environ.get("CODEX_HOME") or args.home + "/.codex",
        })
    reconcile_hc(args.home, args.path, args.remove_hc, args.no_start, args.require_hc)
