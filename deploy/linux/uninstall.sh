#!/usr/bin/env bash
# Stops and removes the Linux systemd user service for `cove node`.
# Local data is preserved by default; pass `--purge` to delete node state.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"

UNIT_NAME="${COVE_SYSTEMD_UNIT:-cove-node.service}"
HOME_DIR="${COVE_HOME:-$HOME}"
NODE_DIR="${COVE_NODE_DIR:-}"
UNIT_DIR=""
COVE_BIN="${COVE_BIN:-}"
PURGE=0

usage() {
  cat <<'EOF'
usage: uninstall.sh [options]
  --unit <name>       systemd user unit name (default: cove-node.service)
  --unit-dir <dir>    systemd user unit directory (default: ~/.config/systemd/user)
  --node-dir <dir>    Node state directory (default: ~/.cove/node)
  --home <dir>        User home directory (default: $HOME)
  --bin <path>        Path to the installed cove executable
  --purge             Also delete local node state directory
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --unit) UNIT_NAME="$2"; shift 2 ;;
    --unit-dir) UNIT_DIR="$2"; shift 2 ;;
    --node-dir) NODE_DIR="$2"; shift 2 ;;
    --home) HOME_DIR="$2"; shift 2 ;;
    --bin) COVE_BIN="$2"; shift 2 ;;
    --purge) PURGE=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "uninstall.sh: unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
done

COVE_BIN="${COVE_BIN:-$HOME_DIR/$(cat "$SCRIPT_DIR/../cove-bin.txt")}"
NODE_DIR="${NODE_DIR:-$HOME_DIR/.cove/node}"
UNIT_DIR="${UNIT_DIR:-${XDG_CONFIG_HOME:-$HOME_DIR/.config}/systemd/user}"

UNIT_PATH="${UNIT_DIR}/${UNIT_NAME}"
installed_codex_home="$(python3 "$SCRIPT_DIR/../registered-codex-home.py" systemd "$UNIT_PATH" "$HOME_DIR")"
systemctl --user disable --now "$UNIT_NAME" >/dev/null 2>&1 || true
rm -f "$UNIT_PATH"
systemctl --user daemon-reload >/dev/null 2>&1 || true

reconcile_code=0
CODEX_HOME="$installed_codex_home" "$COVE_BIN" node agent-files uninstall --home "$HOME_DIR" || reconcile_code=$?
if [ "$PURGE" -eq 1 ] && [ -n "$NODE_DIR" ] && [ "$NODE_DIR" != "/" ]; then
  rm -rf "$NODE_DIR"
  echo "removed ${UNIT_NAME} and purged ${NODE_DIR}"
else
  echo "removed ${UNIT_NAME} (kept data in ${NODE_DIR})"
fi

exit "$reconcile_code"
