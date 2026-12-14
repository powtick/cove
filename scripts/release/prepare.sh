#!/usr/bin/env bash
# Assemble the files and notes for one GitHub Release before publishing the hub image.
set -euo pipefail
: "${IOS_BUILD:?Missing TestFlight build}"

cd "$RUNNER_TEMP/backend/assets"
files=$(jq -er --arg version "$COVE_APP_VERSION" 'select(.version == $version) | .files | keys[]' manifest.json)
jq -er '.files | to_entries[] | "\(.value.sha256)  \(.key)"' manifest.json | sha256sum --check -
assets=("$PWD/manifest.json")
while IFS= read -r file; do
  assets+=("$PWD/$file")
done <<< "$files"
ios="iOS on internal TestFlight, build $IOS_BUILD"

case "$INCLUDE_MAC" in
  true)
    cd "$RUNNER_TEMP/mac"
    shopt -s nullglob
    images=(*.dmg)
    checksums=(*.dmg.sha256)
    if (( ${#images[@]} != 1 || ${#checksums[@]} != 1 )); then
      echo "Expected one Mac DMG and one checksum" >&2
      exit 1
    fi
    sha256sum --check "${images[0]}.sha256"
    assets+=("$PWD/${images[0]}" "$PWD/${images[0]}.sha256")
    notes="Cove $COVE_APP_VERSION · hub, node and Mac (Apple silicon) · $ios"
    ;;
  false)
    readme="https://github.com/$GITHUB_REPOSITORY/blob/v$COVE_APP_VERSION/README.md#build-from-source"
    notes="Cove $COVE_APP_VERSION · hub and node · $ios

This release has no Mac app. [Build it from source]($readme)."
    ;;
  *)
    echo "Expected INCLUDE_MAC to be true or false" >&2
    exit 1
    ;;
esac

mkdir "$RUNNER_TEMP/release"
ln "${assets[@]}" "$RUNNER_TEMP/release/"
printf '%s\n' "$notes" > "$RUNNER_TEMP/notes.md"
