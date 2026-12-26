#!/bin/sh
set -eu

if [ "$#" -eq 0 ]; then
  # Keep xterm out of the desktop data tests while letting backend files share PGlite snapshots.
  bun --conditions=source test --isolate ./desktop/
else
  # Bun rejects a name filter with no matches. Apply caller options to all suites in one run.
  set -- --isolate ./desktop/ "$@"
fi
exec bun --conditions=source test ./backend/ ./tools/mock-hub/ ./tools/plugin-library/ ./scripts/release/ "$@"
