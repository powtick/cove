#!/usr/bin/env bash
# Installs and enables the Linux systemd user service for `cove node`, and runs `loginctl enable-linger`
# so the node stays up without an active login.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
TEMPLATE="${SCRIPT_DIR}/cove-node.service.template"

UNIT_NAME="${COVE_SYSTEMD_UNIT:-cove-node.service}"
say() { printf "cove: %s\n" "$1" >&2; }
HOME_DIR="${COVE_HOME:-$HOME}"
COVE_BIN="${COVE_BIN:-}"
NODE_DIR="${COVE_NODE_DIR:-}"
UNIT_DIR=""
SERVICE_PATH="${COVE_SERVICE_PATH:-}"
ENABLE_LINGER=1
NO_START=0

usage() {
  cat <<'EOF'
usage: install.sh [options]
  --bin <path>        Override the installed cove executable
  --unit <name>       systemd user unit name (default: cove-node.service)
  --unit-dir <dir>    systemd user unit directory (default: ~/.config/systemd/user)
  --node-dir <dir>    Node state directory (default: ~/.cove/node)
  --home <dir>        User home directory (default: $HOME)
  --path <PATH>       PATH passed to the service
  --no-linger         Skip `loginctl enable-linger`
  --no-start          Write the unit file without reloading/enabling systemd
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --bin) COVE_BIN="$2"; shift 2 ;;
    --unit) UNIT_NAME="$2"; shift 2 ;;
    --unit-dir) UNIT_DIR="$2"; shift 2 ;;
    --node-dir) NODE_DIR="$2"; shift 2 ;;
    --home) HOME_DIR="$2"; shift 2 ;;
    --path) SERVICE_PATH="$2"; shift 2 ;;
    --no-linger) ENABLE_LINGER=0; shift ;;
    --no-start) NO_START=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "install.sh: unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
done

COVE_BIN="${COVE_BIN:-$HOME_DIR/$(cat "$SCRIPT_DIR/../cove-bin.txt")}"
NODE_DIR="${NODE_DIR:-$HOME_DIR/.cove/node}"
UNIT_DIR="${UNIT_DIR:-${XDG_CONFIG_HOME:-$HOME_DIR/.config}/systemd/user}"
SERVICE_PATH="${SERVICE_PATH:-$HOME_DIR/.cove/bin:$HOME_DIR/.local/bin:/usr/local/bin:/usr/bin:/bin}"

# hc (herdr-core) holds the agent terminals; check it before installing the service.
if [ -f "$SCRIPT_DIR/check-hc.sh" ]; then
  . "$SCRIPT_DIR/check-hc.sh"
else
  . "$SCRIPT_DIR/../check-hc.sh"
fi

if [ ! -x "$COVE_BIN" ]; then
  echo "install.sh: executable not found or not executable: ${COVE_BIN}" >&2
  exit 1
fi

COVE_BIN="$(cd "$(dirname "$COVE_BIN")" && pwd -P)/$(basename "$COVE_BIN")"

mkdir -p "$UNIT_DIR" "$NODE_DIR"
chmod 700 "$NODE_DIR"

UNIT_PATH="${UNIT_DIR}/${UNIT_NAME}"
TMP_UNIT="${UNIT_PATH}.tmp.$$"
trap 'rm -f "$TMP_UNIT"' EXIT

python3 - "$TEMPLATE" "$TMP_UNIT" \
  "__COVE_BIN__=${COVE_BIN}" \
  "__NODE_DIR__=${NODE_DIR}" \
  "__CODEX_HOME__=${CODEX_HOME:-$HOME_DIR/.codex}" \
  "__HOME__=${HOME_DIR}" \
  "__PATH__=${SERVICE_PATH}" <<'PY'
import sys
from pathlib import Path

src, dst, *pairs = sys.argv[1:]
text = Path(src).read_text(encoding="utf-8")
import re
values = dict(pair.split("=", 1) for pair in pairs)
def expand(line):
    def escape(match):
        value = values[match.group()].replace("%", "%%")
        if line.startswith("ExecStart="):
            value = value.replace("$", "$$")
        if line.startswith(("ExecStart=", "Environment=")):
            value = value.replace(chr(92), chr(92) * 2).replace('"', chr(92) + '"')
        return value
    return re.sub(r"__[A-Z_]+__", escape, line)
text = "".join(expand(line) for line in text.splitlines(keepends=True))
Path(dst).write_text(text, encoding="utf-8")
PY

mv -f "$TMP_UNIT" "$UNIT_PATH"
chmod 644 "$UNIT_PATH"

if ! COVE_HOME="$HOME_DIR" COVE_NODE_DIR="$NODE_DIR" "$COVE_BIN" node agent-files install --home "$HOME_DIR" --bin "$COVE_BIN"; then
  say "Some agent files need attention. Run cove doctor for details."
fi

if [ "$NO_START" -eq 1 ]; then
  echo "installed unit (not started): ${UNIT_PATH}"
  exit 0
fi

systemctl --user daemon-reload
systemctl --user enable --now "$UNIT_NAME"

if [ "$ENABLE_LINGER" -eq 1 ] && command -v loginctl >/dev/null 2>&1; then
  USER_NAME="${USER:-$(id -un)}"
  if ! loginctl enable-linger "$USER_NAME"; then
    echo "warning: could not enable linger for ${USER_NAME}; run 'sudo loginctl enable-linger ${USER_NAME}' so cove-node stays up without an active login session" >&2
  fi
fi

echo "installed and started user unit ${UNIT_NAME} (${UNIT_PATH})"
