# Releasing

This guide covers publishing a Cove release, rehearsing it locally and publishing your own build from a fork.
How installed hubs pick up a release is in
[deployment.md](architecture/deployment.md#install-upgrade-and-uninstall).

## What a release is

[`release.yml`](../.github/workflows/release.yml) builds one version `X.Y.Z` from one commit on `main`.
By default it ships the hub, node, Mac app and iOS app together.

- The GitHub Release tagged `vX.Y.Z` includes the `cove-<platform>` binaries for `macos-arm64`, `macos-x64`,
  `linux-arm64`, `linux-x64` and `windows-x64` (node only, asset `cove-windows-x64` without an extension), each with a raw Ed25519 signature (`.sig`) and an OpenSSH signature (`.sshsig`).
  Both macOS executables carry a timestamped Developer ID Application signature with identifier
  `<prefix>.cove.cli`. The build verifies that signature and team before creating either release signature
  or the manifest. Keep the identifier and team stable so macOS can recognize the tool after upgrades.
  It also includes `install-hub.sh`, `Dockerfile.hub` and `THIRD_PARTY_NOTICES.md`. The backend's `manifest.json`
  records the version and the size and SHA-256 of each of these files.
- When included, the Mac app ships on the same GitHub Release as a notarized `Cove-X.Y.Z-arm64.dmg` with
  its own `.dmg.sha256` checksum and a `Cove-X.Y.Z-arm64.zip` update with `.zip.sshsig`. The Mac job uses
  `ditto` on the stapled app, extracts a fresh copy and checks its code signature, ticket and Gatekeeper assessment.
  The separate update signing step signs the ZIP digest in the same OpenSSH namespace as the binaries.
- GHCR hosts the multi-architecture hub image `ghcr.io/<owner>/cove-hub:X.Y.Z` for `linux/amd64` and `linux/arm64`.
  The image tag has no `v`.
- App Store Connect distributes the iOS app and its notification extension to the existing internal
  TestFlight group. The release notes name the build.

The release public key is compiled into every binary and into `install-hub.sh`. Hubs verify releases before
announcing them and nodes verify every update, so every release must be signed with the same private key.

## Version numbers

- While Cove is in beta, versions are plain `0.x.y`, with no `-beta` or other suffix. iOS accepts only
  numbers in an app version, and GitHub's `releases/latest`, which hubs and `install-hub.sh` use to find new
  releases, skips prereleases.
- By default a release is the next patch after the highest stable `vX.Y.Z` tag, starting from `0.1.1` when
  there is none. Type a version for bigger steps (`0.2.0`, numeric, no leading `v` or zeros), and use `1.0.0`
  once Cove is stable. An existing tag is refused; the workflow does not check that a typed version is
  higher than the latest one.
- The workflow injects the one version into the backend, both iOS targets and, when selected, the Mac app
  (package, renderer and bundle). App build numbers come from the Actions run (see [Ship a version](#ship-a-version)).
  No script edits or commits a version or build number.

## The release signing key

The workflow signs with an Ed25519 private key in PKCS#8 PEM, stored as the `release` environment secret
`COVE_RELEASE_SIGNING_KEY`. To create one, run `bun run backend:dist --public-key` from the repository
root: it creates `~/.config/cove/release-ed25519.pem` (or `$XDG_CONFIG_HOME/cove/release-ed25519.pem` when
that is an absolute path; mode 0600) if it does not exist, and prints the public key (DER SPKI, one line of
base64). Keep the key outside the repository, safe and backed up: losing it means existing hubs can no
longer verify new releases. Only the backend signing and Mac update signing steps receive the secret.
Each creates its own 0600 file under `RUNNER_TEMP`, clears the environment variable before invoking Bun
and deletes the file on exit. The key never appears in arguments, the repository or logs.

## Apps in CI

Only the repository owner can start [release.yml](../.github/workflows/release.yml) by manual dispatch on `main`. The workflow never uses `pull_request_target`, so pull requests from forks cannot run it or access signing secrets. Each client checks its own minimum version in `GET /auth/info` (`min_client.desktop` or `min_client.ios`), so users can update the apps and hub at different times.

### Set up signing once

In GitHub, create the `release` environment, restrict deployments to `main` and require the maintainer’s approval. The owner is the only reviewer, so leave "Prevent self-review" off. Keep the existing backend signing key. New binaries must verify with the public key installed on existing hubs.

Use an Apple Developer team with a **Developer ID Application** certificate, the iOS App ID `<prefix>.cove` with Push Notifications enabled and the notification extension ID `<prefix>.cove.NotificationService`. Keep the Mac bundle ID `<prefix>.cove.desktop` and Developer ID team fixed across releases. Squirrel verifies each replacement against the installed app’s designated requirement. In App Store Connect, create or select the iOS app and an internal TestFlight group; the scripts never create either. Give the team API key access to the app, provisioning, [cloud signing](https://developer.apple.com/help/account/certificates/cloud-managed-certificates/), uploads, TestFlight group assignment and Mac notarization (cloud-managed signing through an API key usually needs the Admin role; confirm on the first run).

1. On a Mac that holds the Developer ID private key, open Keychain Access → My Certificates. Expand **Developer ID Application** for your team and check that the private key appears underneath. Select the identity with its private key, choose File → Export Items, and save a password-protected Personal Information Exchange (`.p12`) file outside the checkout. Export exactly one identity, from the team in `DEVELOPMENT_TEAM`: in Actions several identities are an error. Use a strong, single-line password. The example below uses `~/.config/cove/Developer-ID.p12`.
2. Fill in [release.xcconfig.example](../scripts/release/release.xcconfig.example) as `~/.config/cove/release.xcconfig`. Set `DEVELOPMENT_TEAM`, `COVE_BUNDLE_ID_PREFIX` and the App Store Connect **team** key’s `COVE_ASC_ISSUER_ID`. Keep `AuthKey_<KeyID>.p8` in `~/.appstoreconnect/private_keys/`. For multiple keys, specify `COVE_ASC_KEY_ID` or `COVE_ASC_KEY_PATH`. A custom filename also needs `COVE_ASC_KEY_ID`. Set `COVE_ASC_GROUP_ID` when more than one internal group is available. Restrict the configuration and both key files to your account (mode `0600`). The helper honors `XDG_CONFIG_HOME` and `COVE_RELEASE_CONFIG`, and reads the values from the file only, not from environment variables.
3. From the repository root, install dependencies with `bun install --frozen-lockfile` and authenticate GitHub CLI with permission to manage the environments of the repository named by `RELEASE_REPOSITORY` in `backend/src/shared/constants.ts` (`powtick/cove`). Run the following in Bash or Zsh. Type the export password at the hidden prompt.

```sh
(
  set +x
  set +a
  unset cove_p12_password
  printf 'Developer ID export password: ' >&2
  IFS= read -r -s cove_p12_password </dev/tty || exit 1
  printf '\n' >&2
  printf '%s' "$cove_p12_password" |
    bun --conditions=source scripts/release/upload-app-secrets.ts "$HOME/.config/cove/Developer-ID.p12"
)
```

The helper validates the configuration, team key and export password (using `openssl pkcs12 -legacy` when needed for RC2-40 exports from Keychain Access), then sends each value to `gh` on standard input. It targets only the existing `release` environment of the repository named by `RELEASE_REPOSITORY`. It leaves the backend key untouched. Each run generates a fresh transfer key, so wait for pending releases and re-runs to finish before rotating credentials. If you remove an optional group ID from the configuration, also clear its old variable in GitHub.

| Environment entry | Kind | Source and use |
| --- | --- | --- |
| `COVE_RELEASE_SIGNING_KEY` | Secret, configured separately | Existing Ed25519 PKCS#8 PEM for the backend and installers |
| `COVE_MAC_P12_BASE64` | Secret | Base64 of the Developer ID identity export |
| `COVE_MAC_P12_PASSWORD` | Secret | Export password from standard input |
| `COVE_ASC_PRIVATE_KEY` | Secret | Team key PEM from the `.p8` file for notarization and TestFlight |
| `COVE_RELEASE_ARTIFACT_KEY` | Secret | Helper-generated 32-byte AES key, encoded as hex, for encrypted transfers between jobs |
| `DEVELOPMENT_TEAM` | Variable | Apple Developer team ID |
| `COVE_BUNDLE_ID_PREFIX` | Variable | Reverse DNS prefix for the app IDs |
| `COVE_ASC_KEY_ID` | Variable | App Store Connect team key ID |
| `COVE_ASC_ISSUER_ID` | Variable | Team key issuer UUID |
| `COVE_ASC_GROUP_ID` | Optional variable | Existing internal TestFlight group ID |

The backend and Mac app jobs each save the user keychain search list, import the identity into a temporary keychain, put it first in the list and check for exactly one valid signing identity. Both select the configured team and use the temporary keychain explicitly. Only the Mac app and TestFlight jobs write the API key in a private directory. Cleanup always runs after signing setup, removes temporary credentials and restores any saved search list. A cleanup failure fails the job. Xcode signs the verified iOS archive at export with automatic provisioning and the team API key. This requires no stored iOS distribution certificate or provisioning profile.

### Ship a version

First move the `[Unreleased]` entries in [CHANGELOG.md](../CHANGELOG.md) under a heading for the new version, commit to `main` and push. Wait for push CI to succeed on the exact `main` commit. As repository owner, choose **Actions → release → Run workflow** on `main`, or use one of the following commands. Approve the checked commit when the `release` environment requests review. Expect separate approvals for the selected builds together, the Linux image build, the TestFlight upload and publication.

```sh
gh workflow run release.yml --ref main
```

Leave `version` empty to increment the patch of the highest stable `vX.Y.Z` tag. With no stable tag, the first version is `0.1.1`. To set a new version explicitly, use the following form without a leading `v`.

```sh
gh workflow run release.yml --ref main -f version=1.2.3
```

**To leave out the Mac app for one release**, clear **Include the notarized Mac app** (`mac`) or pass `-f mac=false`. Use this when notarization would hold up the hub, node and iOS release, as for `0.1.1`.

```sh
gh workflow run release.yml --ref main -f mac=false
```

This skips the `mac` job and omits the DMG, checksum, update ZIP and signature. The macOS hub and node binaries still require the Developer ID export and ship signed. The notes link to the [source build instructions](../README.md#build-from-source) for Mac users. The next dispatch defaults to `mac=true` and includes the notarized DMG again. A selected Mac build that fails stops the release.

The workflow injects `X.Y.Z` into every build. For Actions run number `r` and attempt `a`, the app build number is `(1000 + floor(r / 100)).(r % 100).a`. For example, the second attempt of run 42 uses `1000.42.2`. A new attempt gets a distinct iOS build number. Reserve this range for this workflow. Keep its run counter intact. The scripts never commit versions or build numbers.

The `backend` job compiles and signs the five backend binaries. The `image` job on Ubuntu authenticates the encrypted backend assets and verifies the Linux binary digests before building the two-architecture hub image. The `backend`, `mac`, `ios` and `testflight` jobs run on GitHub's [arm64 `xcode-27` image](https://github.com/actions/runner-images/blob/main/images/macos/xcode-27-arm64-Readme.md). Each selects Xcode 27.2 (Swift 6.4.2) with `DEVELOPER_DIR` and stops if that version is unavailable. Local iOS archives require Xcode 27 because Swift 6.3.3 in Xcode 26.6 crashes during archiving.

The `ios` job archives and checks the iOS app and its notification extension. When selected, the `mac` job builds, signs, notarizes and staples the DMG in parallel. Only encrypted intermediate artifacts pass between jobs. After all selected builds succeed, Xcode uploads to internal TestFlight and the workflow waits for processing and verifies membership in the existing internal group. The final job checks the digests and tag, pushes the hub image and publishes the GitHub Release last.

| Destination | What to expect |
| --- | --- |
| [GitHub Releases](https://github.com/powtick/cove/releases) | `vX.Y.Z` at the checked commit, `cove-<platform>` for macOS and Linux on arm64 and x64, their `.sig` and `.sshsig` files, `manifest.json`, `install-hub.sh`, `Dockerfile.hub` and `THIRD_PARTY_NOTICES.md`. With `mac=true`, check for `Cove-X.Y.Z-arm64.dmg`, `.dmg.sha256`, `.zip` and `.zip.sshsig` with that version. The notes identify the iOS build. |
| GHCR | `ghcr.io/powtick/cove-hub:X.Y.Z` for `linux/amd64` and `linux/arm64`. After the first push, set the `cove-hub` package visibility to Public and verify an anonymous pull. |
| TestFlight | The iOS app and its embedded notification service, distributed to the internal group. The archive and IPA stay out of the public release. Its debug symbols are in the GitHub Release as `Cove-iOS-X.Y.Z-BUILD.dSYMs.zip`. |

To check the Mac download, put the DMG and its checksum in one folder and run `shasum -a 256 -c Cove-X.Y.Z-arm64.dmg.sha256` with the actual version. For downloaded `cove` executables, both installers verify the binary against the embedded release key. OpenSSL checks the raw Ed25519 `.sig`. Where OpenSSL cannot load the Ed25519 key, as with the system LibreSSL on macOS, the installers use `ssh-keygen -Y verify` to verify the OpenSSH `.sshsig` against the same key in the `cove-release` namespace. Installation stops if verification fails or a required verifier or signature is missing. The node updater keeps checking the raw Ed25519 signature; the hub checks the raw signature and every OpenSSH signature before caching a release.

The third-party notices travel with every product: each `cove` executable embeds them (`cove notices`), the hub image has `/app/THIRD_PARTY_NOTICES.md`, the Mac app has `Contents/Resources/THIRD_PARTY_NOTICES.md` and the iOS app `THIRD_PARTY_NOTICES.md` at the root of its bundle. The packaging scripts compare the bundled copies byte for byte with the repository's file and stop before upload when one is missing, empty or different.

### Read an iOS crash report

A report from a device (`.ips`) names addresses, not lines. Download `Cove-iOS-X.Y.Z-BUILD.dSYMs.zip` from the release whose version and build the report names, unpack it and run on a Mac with Xcode:

```sh
python3 "$(xcode-select -p)/../SharedFrameworks/CoreSymbolicationDT.framework/Resources/CrashSymbolicator.py" \
  -d dSYMs -o crash.txt --pretty Cove.ips
```

The workflow compares the build ids of the symbols with those of the app before it uploads. Releases up to 0.1.29 have no such file.

### Recover from a failed run

A build failure stops the run before TestFlight, GHCR or release publication. Check the failed job first. Apple, GHCR and GitHub commit changes independently. A late failure can leave a processed TestFlight build, a registry tag or a GitHub draft. Check those destinations before repeating a step. If only the final job failed, use **Re-run failed jobs** while the encrypted artifacts are available (one day) to reuse the verified iOS build. Re-running the TestFlight job builds a fresh archive for the new attempt. For a group assignment alone, `COVE_APP_VERSION=X.Y.Z bun run ios:testflight --assign BUILD` checks and assigns an existing upload using your local team API key. It does not publish a GitHub Release.

For Mac signing failures, check the failed command and the counts in the signing step. The temporary keychain must appear in the search list after setup. Zero identities means the import yielded no certificate and private key pair. One identity with zero valid identities points to a certificate validity or trust problem. If the identity is valid but team selection fails, check that the export contains a Developer ID Application certificate for `DEVELOPMENT_TEAM`. The import step keeps the raw output of `security -i` private. Packaging and notarization tools can show the signer's name, team ID and certificate hash in the job log. The signing step masks the temporary keychain password and API key path in Actions.

Nothing is rolled back automatically. If a failed run left a draft release or a tag behind, remove it by hand before shipping that version again, for example `gh release delete vX.Y.Z --cleanup-tag`: an existing tag blocks publishing the same version.

For local packaging checks, `bun run desktop:dist --local`, `--sign-only` and `bun run ios:testflight --check` use the development version `0.0.0` and build `1` by default. Any other local distribution build needs `COVE_APP_VERSION` and `COVE_BUILD_NUMBER`. Use `release.yml` for official releases.

## Dry runs and the offline fallback

Rehearse the backend part of a release locally with a temporary key. `--dry-run` takes the output
directory, which must not exist yet; the version comes from the `v*` tags in your clone (run
`git fetch --tags` first), and nothing is uploaded:

```sh
tmp=$(mktemp -d) && XDG_CONFIG_HOME="$tmp" bun run backend:dist --dry-run "$tmp/assets"
```

The binaries and `install-hub.sh` from a rehearsal trust only that temporary key. Never use the rehearsal
key, or anything built with it, to import into or install on a hub or node that trusts another public key:
a rehearsal binary would make it trust a key that is about to be deleted. Delete the directory when you are
done.

On macOS, both local modes use the [Apple configuration](#local-app-builds) to sign the Mac binaries
when a team is configured. A missing or ambiguous identity for a configured team stops the build.
Without a configured team or on other hosts the script warns and keeps Bun's signature. Those builds
lack a stable Developer ID for folder permissions. The Ed25519 signatures still apply. If a rehearsal
uses a temporary `XDG_CONFIG_HOME`, set `COVE_RELEASE_CONFIG` to the usual file to test Apple signing.

Without GitHub, the same script builds signed bundles and can import them into a hub:

```sh
bun run backend:dist                               # build a bundle only
bun run backend:dist --version 1.2.3 --stage       # build and import into the local hub (data dir: COVE_HUB_DIR)
bun run backend:dist --compose /path/compose.yaml  # build and import into a Compose deployment's hub service
```

These sign with the key in `~/.config/cove/` (or `$XDG_CONFIG_HOME/cove/`) and create a new one if it is
missing. A hub accepts only bundles signed with the key it was built with, so use a copy of the release
key. Each run produces a new version: the highest three-part version under `dist/backend/` plus one patch,
starting from `0.1.1`; that numbering ignores the GitHub tags, so pass `--version` to stay in step with
published releases. `--version` accepts only three-part numbers and never overwrites an existing one. All
five binaries and both signatures are verified before they are published to
`dist/backend/<version>/<platform>/{cove,cove.sig,cove.sshsig}`. With `--compose` the service must be named
`hub` and `/data/` inside the container must be writable; pass the same `COMPOSE_PROJECT_NAME` if you use a
custom project name. Imports only announce a version: start the update with "Update all" in the device
module or `cove hub upgrade`. A hub that predates automatic fetching must first be given a build with the
same public key by hand; after that it checks the public release source itself.

## Local app builds

Official app builds come from the workflow above. Builds that need no developer account are described in
[deployment.md](architecture/deployment.md#building-the-apps); this section covers signing on your own Mac.

`bun run backend:dist` on macOS, `bun run desktop:dist`, `bun run ios:testflight` and `bun run ios:sim` read one configuration file outside
the repository, shared by every checkout: `~/.config/cove/release.xcconfig`,
`$XDG_CONFIG_HOME/cove/release.xcconfig` when that is an absolute path, or the file named by
`COVE_RELEASE_CONFIG`. A missing default file is fine for local builds; a file named by
`COVE_RELEASE_CONFIG` that cannot be read is an error. Non-empty environment variables of the same name
override every setting, and Actions uses the environment alone. Private key contents and passwords never go
into the file, arguments or logs.

| Setting | Meaning |
|---|---|
| `DEVELOPMENT_TEAM` | Apple Developer team ID (Membership details) |
| `COVE_BUNDLE_ID_PREFIX` | Your reverse-DNS prefix: iOS uses `<prefix>.cove`, the Mac app `<prefix>.cove.desktop` and the command-line tool `<prefix>.cove.cli`. Required with a team. Only when neither the team nor the prefix is set does the prefix default to `local` |
| `COVE_DEVELOPER_ID` | Developer ID Application certificate (full name or SHA-1), only when the team has several; local only |
| `COVE_NOTARY_PROFILE` | Keychain profile created with `xcrun notarytool store-credentials`; a local alternative to the API key for notarization |
| `COVE_ASC_ISSUER_ID`, `COVE_ASC_KEY_PATH`, `COVE_ASC_KEY_ID` | App Store Connect team API key, used by both platforms. A single `AuthKey_<KeyID>.p8` in `~/.appstoreconnect/private_keys/` (mode 600) is found automatically |
| `COVE_ASC_GROUP_ID` | Internal TestFlight group, when there is more than one |

- **Desktop.** Packaging uses macOS utilities and electron-builder without calling `xcodebuild`.
  For notarization, install the Command Line Tools for Xcode or full Xcode. Check that
  `xcrun --find notarytool` and `xcrun --find stapler` both resolve.
  `bun run desktop:dist` packages the app for Apple silicon into
  `desktop/dist/Cove-<version>-arm64<suffix>/` (the DMG and `mac-arm64/Cove.app`) and publishes nothing.
  `--release` builds, signs with Developer ID, notarizes and staples the DMG and app, and produces the verified update ZIP. Only CI signs the ZIP with the release key. Every release-mode build sets `COVE_UPDATES=true` in the bundled main process, including automatic selection when notarization credentials are configured.
  Missing credentials are an error. `--sign-only` signs with Developer ID without notarizing (suffix
  `-unnotarized`), and `--local` makes an ad hoc signed build for your own Mac (suffix `-local`). Without a
  flag the script releases when notarization credentials are configured and builds locally otherwise. Do not
  distribute test builds. Packaging generates the Mac icon from the iPhone AppIcon. If notarization is
  rejected, read the log with `xcrun notarytool log <submission>`.
- **iOS.** `bun run ios:testflight --check` archives with an ad hoc signature and checks it with no account
  and no upload: display name, AppIcon, version, encryption declaration, local-network settings, the embedded
  `PlugIns/NotificationService.appex`, the shared keychain group, `aps-environment=production` and the
  bundled notices. The check build leaves `CoveDistribution` empty. TestFlight release and `--archive` builds
  set it to `testflight`. The workflow's `--upload` step verifies the marker in the existing archive before export.
- **APNs.** To send push notifications, give the hub the APNs key with `cove hub apns import` and the app's
  bundle ID in `config.json`, as described in [deployment.md](architecture/deployment.md#hub-configuration).
  The bundle ID is the APNs topic, so it must be the iOS app's bundle ID.

## Publishing your own build

For someone who forks the source and ships their own hub, node and apps. The identifiers in the repository
are the official ones and stay as they are; account details live outside it, in
`~/.config/cove/release.xcconfig` and the `release` environment. A build you publish trusts only your
release key, so hubs and nodes installed from your releases never accept official releases, and official
ones never accept yours. A modified build you distribute to others needs its own name and icon
([TRADEMARK.md](../TRADEMARK.md)).

### What to replace

| Item | Where | What it controls | Example |
|---|---|---|---|
| Release signing key | `~/.config/cove/release-ed25519.pem` locally; secret `COVE_RELEASE_SIGNING_KEY` of the `release` environment | Signs every binary and the Mac update ZIP. Its public key is derived at build time and compiled into `cove` and `install-hub.sh` (`scripts/release/backend.ts`); the hub hands it to the node installer | A new key from `bun run backend:dist --public-key` |
| `RELEASE_REPOSITORY` | `backend/src/shared/constants.ts`, `"powtick/cove"` | The repository whose latest release hubs check and `install-hub.sh` downloads; its owner names the image the installer pulls (`deploy/install-hub.sh`); the repository the secrets helper writes to | `your-account/cove` |
| `RELEASE_API` | `backend/src/shared/constants.ts` | The API that repository is read from. Keep it for github.com | `https://api.github.com` |
| Repository owner | Your GitHub repository (`github.repository_owner` in `release.yml`) | Who may run the release workflow, and the image `ghcr.io/<owner>/cove-hub` (lowercased). Must be the owner of `RELEASE_REPOSITORY` | `your-account` |
| `release` environment | Repository settings → Environments | Approval before every job that reads credentials; holds the secrets and variables | Deployments from `main`, you as the reviewer |
| Environment secrets and variables | Set by `scripts/release/upload-app-secrets.ts`, except `COVE_RELEASE_SIGNING_KEY` | Mac signing, notarization, the iOS upload and encrypted transfers between jobs | See [the table above](#set-up-signing-once) |
| `cove-hub` package visibility | GitHub Packages → `cove-hub` → Package settings | Anonymous installs must be able to pull the image | Public |
| Links to the official repository | Every `powtick/cove` in README.md, SECURITY.md, CHANGELOG.md, THIRD_PARTY_NOTICES.md, docs and `.github/ISSUE_TEMPLATE/config.yml` (`git grep -n powtick`) | Install command, badges, release and clone links, the security link in the issue chooser | `https://github.com/your-account/cove` |
| `DEVELOPMENT_TEAM` | `release.xcconfig` and the environment variable | Apple team that signs both apps and the macOS binaries | `ABCDE12345` |
| `COVE_BUNDLE_ID_PREFIX` | `release.xcconfig` and the environment variable | iOS app `<prefix>.cove`, its extension `<prefix>.cove.NotificationService`, the keychain group `<team>.<prefix>.cove.push`, the link handler `<prefix>.cove.connect`, Mac app `<prefix>.cove.desktop` and macOS binary `<prefix>.cove.cli` (`scripts/release/common.ts`, `apple/project.yml`) | `com.example`, giving `com.example.cove` |
| `COVE_IOS_BUNDLE_ID` | Xcode build setting, default `local.cove` (`apple/project.yml`) | The scripts set it from the prefix; set it yourself only when you build and run from Xcode | `com.example.cove` |
| App Store Connect | Your Apple account | The `<prefix>.cove` App ID with Push Notifications, the extension ID, the app record, one internal TestFlight group and a team API key (`COVE_ASC_*`) | Created once by hand |
| Developer ID Application certificate | Your Apple account, exported as `.p12` | Signs the macOS binaries, Mac app and DMG | Exactly one identity in the export |
| APNs key | Hub data directory, `apns/key.p8`, written by `cove hub apns import --file` | Lets your hub send push notifications | `AuthKey_KEYID12345.p8` |
| APNs settings | Hub `config.json`, `apns` | `bundle_id` is the APNs topic (`backend/src/platform/apns.ts`) and must be your iOS bundle ID | `{"key_id":"KEYID12345","team_id":"ABCDE12345","bundle_id":"com.example.cove"}` |
| App name | `APP_NAME` in `scripts/release/common.ts`; `apple/project.yml` (project, app target, `INFOPLIST_KEY_CFBundleDisplayName`); `apple/NotificationService/Info.plist`; `desktop/src/renderer/index.html`; the product name in `design/strings/` | Product and display name of both apps, the `.app` and DMG names | Your own name |
| App icon | `apple/App/Assets.xcassets/AppIcon.appiconset/AppIcon.png`, an opaque 1024 × 1024 PNG; the logo in `design/tokens/marks.js` | The icon of both apps (the Mac icon is generated from it) and the in-app logo | Your own icon |

There is no single setting for the app name: `scripts/release/xcode.ts` checks that `APP_NAME` matches the
project name, the app target and the display name in `apple/project.yml`, and the app tests import the
target by name, so these change together.

These identifiers can stay as they are:

- **`dev.powtick.cove.credentials`** (keychain service, `apple/Sources/CoveKit/Domains/CredentialStore.swift`)
  and **`dev.powtick.cove.localPreferences.v1`** (preferences key, `apple/Sources/CoveKit/Config.swift`).
  Keychain items belong to the app's keychain groups, which include the team ID and bundle ID, and
  preferences to the app's own container, so a build with your bundle ID never shares them with the
  official app. You may rename them before your first release. Renaming them later makes installed apps
  forget their saved domains and credentials (each domain must be paired again) and reset local preferences.
- **The `cove://` link scheme.** Hubs write pairing links with it (`backend/src/ops/link.ts`) and both apps
  open and parse it (`apple/Info.plist`, `scripts/release/desktop.ts`, `desktop/src/main/index.ts`);
  changing it in one place breaks pairing.
- **The image name `cove-hub`**, which the workflow and the installer both use, the SSH signature namespace
  `cove-release`, and the local service names (`com.cove.node`, `com.cove.hc`, `cove-node.service`, and the
  hub's `com.cove.hub.<id>` or `cove-hub-<id>.service`), by which the install scripts and installed nodes
  find their services.

What the workflow fixes in code: it releases only when the account that starts it is the repository's owner,
so a repository owned by an organization cannot release with it as is; it needs a `ci.yml` push run that
succeeded on the commit; the environment is named `release`; the Mac build is Apple silicon only; and the
iOS build is exported for internal TestFlight testing only.

### Order of steps

1. **Repository.** Put the source in a GitHub repository owned by your personal account, with Actions
   enabled and `ci.yml` intact.
2. **Identity.** Set `RELEASE_REPOSITORY` to your `owner/repository`, point the `powtick/cove` links at
   your repository, change the app name and icon if you will distribute a modified build, and commit to
   `main` until CI is green. Hubs installed with your `install-hub.sh` record your source in `config.json`
   (`release.repository`, `release.api_url`; see
   [deployment.md](architecture/deployment.md#hub-configuration)). Pointing an existing hub at your
   repository does not work: it verifies releases with the key it was built with.
3. **Release key.** Run `bun run backend:dist --public-key` and back up the PEM it creates. You never paste
   the public key anywhere: every build derives it from the signing key and compiles it in with
   `--define COVE_RELEASE_SPKI`. Builds without a key, from source or from `deploy/docker/Dockerfile`
   without the `COVE_RELEASE_SPKI` build argument, neither fetch nor import releases.
4. **Environment.** Create the `release` environment (deployments from `main`, you as the reviewer) and
   store the PEM as `COVE_RELEASE_SIGNING_KEY`.
5. **Apple account.** Create the Developer ID Application certificate and export it, register
   `<prefix>.cove` with Push Notifications and `<prefix>.cove.NotificationService`, create the App Store
   Connect app record and an internal TestFlight group, and create a team API key.
6. **Configuration and secrets.** Fill in `~/.config/cove/release.xcconfig`, place the `.p8`, and run the
   secrets helper from your checkout as in [Set up signing once](#set-up-signing-once). Optionally check
   locally with `bun run desktop:dist --local` or `--sign-only` and `bun run ios:testflight --check`.
7. **First release.** [Ship a version](#ship-a-version), approve each prompt, then make the `cove-hub`
   package public, check an anonymous pull and install a hub from your release.
8. **Push notifications.** Create an APNs authentication key in your Apple Developer account, import it on
   your hub with `cove hub apns import --file`, add `apns` with your key ID, team ID and iOS bundle ID to the
   hub's `config.json`, keep the `push` module enabled and restart the hub.
