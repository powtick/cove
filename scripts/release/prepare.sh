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
# The app itself stays in TestFlight. Its symbols turn a crash report of this build into lines of code.
symbols="$RUNNER_TEMP/symbols/Cove-iOS-$COVE_APP_VERSION-$IOS_BUILD.dSYMs.zip"
if [[ ! -s "$symbols" ]]; then
  echo "Expected the debug symbols of iOS build $IOS_BUILD" >&2
  exit 1
fi
assets+=("$symbols")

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
    updates=(*.zip)
    signatures=(*.sshsig)
    zip="Cove-$COVE_APP_VERSION-arm64.zip"
    if (( ${#updates[@]} != 1 || ${#signatures[@]} != 1 )) || [[ ! -s "$zip" || ! -s "$zip.sshsig" ]]; then
      echo "Expected one Mac update zip and its OpenSSH signature for $COVE_APP_VERSION" >&2
      exit 1
    fi
    sha256sum --check "${images[0]}.sha256"
    assets+=("$PWD/${images[0]}" "$PWD/${images[0]}.sha256" "$PWD/$zip" "$PWD/$zip.sshsig")
    notes="Cove $COVE_APP_VERSION · hub, node and Mac (Apple silicon) · $ios

If you run Cove 0.1.3 or earlier, install the Mac app from this DMG once and upgrade your hub to use in-app updates."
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
