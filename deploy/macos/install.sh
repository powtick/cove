#!/usr/bin/env bash
# Installs and starts the macOS launchd user agent for `cove node`.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"

LABEL="${COVE_LAUNCHD_LABEL:-com.cove.node}"
say() { printf "cove: %s\n" "$1" >&2; }
HOME_DIR="${COVE_HOME:-$HOME}"
COVE_BIN="${COVE_BIN:-}"
NODE_DIR="${COVE_NODE_DIR:-}"
LOG_DIR="${COVE_LOG_DIR:-}"
PLIST_PATH=""
SERVICE_PATH="${COVE_SERVICE_PATH:-}"
NO_START=0

usage() {
  cat <<'EOF'
usage: install.sh [options]
  --bin <path>        Override the installed cove executable
  --label <label>     launchd agent label (default: com.cove.node)
  --node-dir <dir>    Node state directory (default: ~/.cove/node)
  --home <dir>        User home directory (default: $HOME)
  --log-dir <dir>     Stdout/stderr log directory (default: <node-dir>/logs)
  --plist <path>      Output plist path (default: ~/Library/LaunchAgents/<label>.plist)
  --path <PATH>       PATH passed to the launchd agent
  --no-start          Write and validate both plists without bootstrapping launchd
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --bin) COVE_BIN="$2"; shift 2 ;;
    --label) LABEL="$2"; shift 2 ;;
    --node-dir) NODE_DIR="$2"; shift 2 ;;
    --home) HOME_DIR="$2"; shift 2 ;;
    --log-dir) LOG_DIR="$2"; shift 2 ;;
    --plist) PLIST_PATH="$2"; shift 2 ;;
    --path) SERVICE_PATH="$2"; shift 2 ;;
    --no-start) NO_START=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "install.sh: unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
done

COVE_BIN="${COVE_BIN:-$HOME_DIR/$(cat "$SCRIPT_DIR/../cove-bin.txt")}"
NODE_DIR="${NODE_DIR:-$HOME_DIR/.cove/node}"
LOG_DIR="${LOG_DIR:-$NODE_DIR/logs}"
SERVICE_PATH="${SERVICE_PATH:-$HOME_DIR/.cove/bin:$HOME_DIR/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin}"

if [ -z "$PLIST_PATH" ]; then
  PLIST_PATH="${HOME_DIR}/Library/LaunchAgents/${LABEL}.plist"
fi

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

mkdir -p "$(dirname "$PLIST_PATH")"
mkdir -p "$NODE_DIR" "$LOG_DIR"
chmod 700 "$NODE_DIR" "$LOG_DIR"

DOMAIN="gui/$(id -u)"
if [ "$NO_START" -eq 0 ] && ! launchctl print "$DOMAIN" >/dev/null 2>&1; then
  say "No desktop login. The services will start at the next login."
  NO_START=1
fi
if [ "$NO_START" -eq 1 ]; then set -- --no-start; fi
python3 "$SCRIPT_DIR/launch_agents.py" --home "$HOME_DIR" --path "$SERVICE_PATH" \
  --node "$PLIST_PATH" "$LABEL" "$COVE_BIN" "$NODE_DIR" "$LOG_DIR" "$@"

if ! COVE_HOME="$HOME_DIR" COVE_NODE_DIR="$NODE_DIR" "$COVE_BIN" node agent-files install --home "$HOME_DIR" --bin "$COVE_BIN"; then
  say "Some agent files need attention. Run cove doctor for details."
fi

if [ "$NO_START" -eq 1 ]; then
  echo "installed plist (not started): ${PLIST_PATH}"
  exit 0
fi

launchctl bootout "${DOMAIN}/${LABEL}" >/dev/null 2>&1 || true
launchctl enable "${DOMAIN}/${LABEL}"
launchctl bootstrap "$DOMAIN" "$PLIST_PATH"
launchctl kickstart -k "${DOMAIN}/${LABEL}"
echo "installed and started ${DOMAIN}/${LABEL} (${PLIST_PATH})"
