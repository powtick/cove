#!/usr/bin/env bash
# Stops and removes the macOS launchd user agent for `cove node`.
# Local data is preserved by default; pass `--purge` to delete node state.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"

LABEL="${COVE_LAUNCHD_LABEL:-com.cove.node}"
HOME_DIR="${COVE_HOME:-$HOME}"
NODE_DIR="${COVE_NODE_DIR:-}"
PLIST_PATH=""
COVE_BIN="${COVE_BIN:-}"
PURGE=0

usage() {
  cat <<'EOF'
usage: uninstall.sh [options]
  --label <label>     launchd agent label (default: com.cove.node)
  --plist <path>      Plist path (default: ~/Library/LaunchAgents/<label>.plist)
  --node-dir <dir>    Node state directory (default: ~/.cove/node)
  --home <dir>        User home directory (default: $HOME)
  --bin <path>        Path to the installed cove executable
  --purge             Also delete local node state directory
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --label) LABEL="$2"; shift 2 ;;
    --plist) PLIST_PATH="$2"; shift 2 ;;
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

if [ -z "$PLIST_PATH" ]; then
  PLIST_PATH="${HOME_DIR}/Library/LaunchAgents/${LABEL}.plist"
fi

installed_codex_home="$(python3 "$SCRIPT_DIR/../registered-codex-home.py" launchd "$PLIST_PATH" "$HOME_DIR")"
DOMAIN="gui/$(id -u)"
launchctl bootout "${DOMAIN}/${LABEL}" >/dev/null 2>&1 || true
rm -f "$PLIST_PATH"
python3 "$SCRIPT_DIR/launch_agents.py" --home "$HOME_DIR" --remove-hc

reconcile_code=0
CODEX_HOME="$installed_codex_home" "$COVE_BIN" node agent-files uninstall --home "$HOME_DIR" || reconcile_code=$?
if [ "$PURGE" -eq 1 ] && [ -n "$NODE_DIR" ] && [ "$NODE_DIR" != "/" ]; then
  rm -rf "$NODE_DIR"
  echo "removed ${DOMAIN}/${LABEL} and purged ${NODE_DIR}"
else
  echo "removed ${DOMAIN}/${LABEL} (kept data in ${NODE_DIR})"
fi

exit "$reconcile_code"
