"""Read the Codex home recorded by a Cove user-service installer."""
import plistlib
import shlex
import sys
from pathlib import Path


def systemd_codex_home(text):
    section = None
    value = None
    for line in text.splitlines():
        line = line.strip()
        if line.startswith("["):
            section = line
        key, sep, args = line.partition("=")
        if section != "[Service]" or not sep or key.strip() != "Environment":
            continue
        if not args.strip():
            value = None
        for assignment in shlex.split(args):
            name, equals, path = assignment.partition("=")
            if equals and name == "CODEX_HOME":
                value = path.replace("%%", "%")
    return value


def installed_home(kind, service_file):
    try:
        data = service_file.read_bytes()
    except FileNotFoundError:
        return None
    if kind == "launchd":
        return plistlib.loads(data).get("EnvironmentVariables", {}).get("CODEX_HOME")
    return systemd_codex_home(data.decode("utf-8"))


if __name__ == "__main__":
    kind, service, home = sys.argv[1:]
    print(installed_home(kind, Path(service)) or Path(home) / ".codex")
