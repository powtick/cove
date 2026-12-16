#!/usr/bin/env bash
# Limit the release key to this signing step and keep it out of child environments.
set +x
set -euo pipefail
: "${COVE_RELEASE_SIGNING_KEY:?Missing signing key}"
umask 077
XDG_CONFIG_HOME=$(mktemp -d "$RUNNER_TEMP/signing-XXXXXXXX")
export XDG_CONFIG_HOME
trap 'rm -rf "$XDG_CONFIG_HOME"' EXIT
mkdir "$XDG_CONFIG_HOME/cove"
printf '%s\n' "$COVE_RELEASE_SIGNING_KEY" > "$XDG_CONFIG_HOME/cove/release-ed25519.pem"
unset COVE_RELEASE_SIGNING_KEY
"$@"
