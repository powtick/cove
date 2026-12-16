# Code layout, versions and local development

This document is the single source for Cove's **version table, code directory boundaries and local development/testing plan**. For setup commands see [README.md](../../README.md), for contributor rules see [AGENTS.md](../../AGENTS.md), for coding rules see [coding conventions](conventions.md), and for the database see [database.md](database.md).

## Tech stack and version table

Version principle: adopt mainstream stable releases, don't chase just-released versions; use LTS where it exists. The client minimum OS is one generation behind the latest (supporting the iOS/macOS 26 native glass material so two visual styles need not be maintained). `scripts/check-docs.py` checks the table below against the repository configuration automatically:

| Component | Version | Source checked and notes |
|---|---|---|
| Bun | 1.4 | `package.json` `@types/bun`, CI `bun-version`; no LTS, use the stable release |
| node terminal emulator | xterm.js 6 | `@xterm/headless`, `@xterm/addon-serialize`, `@xterm/addon-unicode-graphemes` in `backend/package.json`. Node and desktop update [grapheme widths](terminals.md#4-nodes-terminal-emulator) together |
| TypeScript | 7.0 | `package.json` `typescript`; stable, matching ABP |
| PostgreSQL | 18 | the Postgres version written in the docs, CI and `deploy/`; official `postgres:18` image for production deployment; PGlite 0.5 (matching 18) for local development |
| Swift | 6 (`swift-tools-version` 6.2) | `apple/Package.swift` and `apple/project.yml` set the tools and language versions. Linux CI builds AgentBridgeKit and CoveKit in `swift:6.4`. The App target also depends on swift-markdown-ui 2.4.1 and HighlightSwift 1.2.0 (Markdown and code highlighting in the conversation, pinned to exact versions in `apple/project.yml`) |
| Xcode for iOS archives | 27 | Swift 6.3.3 in Xcode 26.6 crashes during the iOS Release archive. [release.yml](../../.github/workflows/release.yml) selects Xcode 27.2 (Swift 6.4.2) on the `xcode-27` runner for Mac packaging, iOS archives and TestFlight. |
| macOS / iOS minimum version | 26 | `apple/Package.swift`, `apple/project.yml` (the iOS App declares the camera usage for pairing QR scanning, accounts and session photos here; photos are picked with the system picker. `Package.swift` keeps macOS for the local `swift test`) |
| Desktop macOS minimum version | 26.0 | `MIN_MACOS` in `scripts/release/common.ts`, used for desktop packaging |
| Biome | 2.6 | `package.json` `@biomejs/biome`, root `biome.jsonc`; code formatting and checks |
| Node | 26 in CI, 24+ locally | The `abp-node` job pins 26. ABP's [smoke test](../../abp/tools/node-smoke/smoke.mjs) requires 24 or later, which also satisfies TypeScript and the desktop build tools. |
| Electron | 45 | `desktop/package.json`; the desktop shell, built with electron-vite 6 (Vite 8) and packaged for macOS with electron-builder 26. Desktop packaging uses macOS utilities without calling `xcodebuild`. The Command Line Tools for Xcode include `notarytool` and `stapler` for notarization. |
| herdr-core (`hc`) | 0.1.23 and up | external program on the machine, not bundled into Cove's package and not a runtime dependency; the minimum version Cove needs is in `backend/src/shared/constants.ts`, checked at install and verified when node connects (see [terminals.md](terminals.md)) |
| React | 19 | `desktop/package.json`; the UI also uses Base UI 1, Tailwind CSS 4, Zustand 5, TanStack Virtual 3, lucide-react, xterm.js 6 (with the WebGL, Unicode 15 grapheme cluster (`15-graphemes`), link and search addons), lean-qr 2 (pairing QR codes, also used by the backend to draw codes in the terminal), react-markdown 10 + remark-gfm + remark-cjk-friendly for Markdown (the parsing rules are in `desktop/src/renderer/src/md/dialect.ts`), shiki 4 for code highlighting (loaded on demand), CodeMirror 6 for the file panel editor (language packs loaded on demand, highlighting maps `@lezer/highlight` onto the content palette), and the fonts Geist / Geist Mono / JetBrains Mono (terminal; CJK falls back to PingFang SC) |

Selection notes: the backend uses Bun + TypeScript because single-file bundling is mature and it ships with PTY terminals, a WebSocket server and SQL, matching the ABP toolchain; the agent's terminal is owned by the terminal manager (herdr-core), so node restarts and upgrades don't affect sessions; Bun-specific interfaces are isolated in code to keep them replaceable.

## Directory layout and module boundaries

### Current repository skeleton

- `backend/src/cli.ts` is the single entry point for the hub and node, which run separately. Both clients connect to the hub. The node uses herdr-core via `node/terminal-hosts/`, with emulation and input in `node/terminal/` (see [terminals.md](terminals.md)). Tests live in `backend/test/`.
- `apple/App/`: mobile SwiftUI views (iPhone/iPad only) and `apple/App/Localizable.xcstrings`. Session background updates with the subscription in `SessionDetailModel`; the main page and the pushed Agent page share cards and answer state. `SessionDetail/Background/BackgroundPreview.swift` reads the three sample kinds and nested requests only for the debug preview. XcodeGen bundles `background.json` and `background-cards.json` from `design/fixtures/` into the debug build and excludes both from Release.
- `apple/Sources/CoveKit/` is the mobile core package, with tests in `apple/Tests/CoveKitTests/`. `apple/NotificationService/` (the iOS notification service extension) and the App share CoveKit's push decryption and display rules, copy and mark images.
- `scripts/release/` contains the packaging commands and their offline tests. The repository owner dispatches [release.yml](../../.github/workflows/release.yml) on main. Linux runs `bun run backend:dist` for the [four-platform release](../../deploy/README.md#public-releases) and builds the multi-architecture hub image. Hosted Macs run `bun run ios:testflight` for the iOS archive and, by default, `bun run desktop:dist` in parallel for a notarized Apple silicon DMG and a signed update ZIP. Only TestFlight archives set `COVE_DISTRIBUTION=testflight` for the app’s `CoveDistribution` entry. Local builds leave it empty. Setting `mac=false` skips the desktop job for that release. For Mac signing, `signing.ts` adds a temporary keychain to the user search list and writes `keychain_path` to `GITHUB_OUTPUT`. The workflow passes that path to `desktop.ts` and electron-builder as `CSC_KEYCHAIN`. Cleanup restores the saved list. Vite injects the product version into the renderer, Electron reads the staged package and Xcode applies the version to both the app and NotificationService. Archive checks verify the distribution marker before upload, production APNs, the shared keychain group and both targets' metadata. Release builds embed `THIRD_PARTY_NOTICES.md` in each `cove` executable and include a readable copy in the release assets, hub images, macOS app and iOS app. The macOS and iOS packaging scripts compare the bundled notices byte for byte with the root `THIRD_PARTY_NOTICES.md`. The file lives in `Contents/Resources/` on macOS and at the root of the app bundle on iOS. After TestFlight membership is verified, [prepare.sh](../../scripts/release/prepare.sh) checks the backend manifest, verifies the DMG checksum and requires the matching ZIP and OpenSSH signature when selected and assembles the GitHub Release files and notes. Local commands, including `bun run ios:sim`, share [release.xcconfig](../../scripts/release/release.xcconfig.example). See [packaging](deployment.md#building-the-apps).
- `desktop/`: the desktop client (Electron + React), connected to a real hub. `src/main/` (windows, native menu, whole-window zoom remembered across launches), `src/preload/` (exposes only the interface in `src/shared/bridge.ts`), `src/renderer/src/` (the UI; touches the host only through `platform/`, so the same UI also runs in a browser, and Base UI is used only through `ui/`, both enforced by `biome.jsonc`); tests are in `desktop/test/`. To preview an update state in the browser, append `?update=available&required=1`. Other values are `downloading`, `preparing`, `ready`, `failed` and `readonly`. Omit `required` for an optional update or omit both for no offer. Add `&pairing=1` to simulate a temporary pairing offer cleared by `dismissPairing()`. When a session switches model, `data/outbox.ts` records the switch result per input id only for the first message of that pending switch, and returns the original draft to the composer only after an explicit switch failure (see [model access](models.md)).
- The two desktop panes share one `session/subscribe` and one [background](../../design/background.md) index. `data/feed.ts` follows the ABP engine, merging snapshots, patches and earlier history read on demand. Incomplete details keep the known items of the same generation, and counts use only what was reported this time. `background/projection.ts` and `data/timeline.ts` first locate the creation time across all visible entries, then use `Item.parent` to place the creation row and its anchor together in the conversation they belong to. Only the preview uses sample receipts.
- `data/background-actions.ts` keeps write state by domain, session and timeline generation. Manually resending the same message reuses the original key; new identical `user_message`s from the same Agent are confirmed delivered one by one in order. After stopping, wait for the subscription to confirm. Request cards share submit state by session, request id and occurrence; switching panes keeps failures and retries, and a success waits for the subscription to withdraw the card. `data/background-pages.ts` pages through command output and Monitor events, and no longer uses old results after the overlay closes or the generation changes.
- `design/`: design specs and design checks; `design/tokens/` (design variables and marks; after a change run `bun scripts/gen-notice-icons.ts` to generate the desktop PNG glyph table `desktop/src/shared/notice-icons.json` and the mobile `apple/NotificationMarks.xcassets/` from `marks.js` at the same time. Both ends share the transparent background and mid-grey, while size and position are computed on each side and verified by `bun run check:generated`), `design/strings/` ([the Chinese/English string tables](../../design/foundations.md#languages), run `python3 scripts/gen-strings.py` to generate the Apple String Catalog and the desktop `desktop/src/shared/strings.json`), `design/fixtures/` (the sample data and states for desktop rendering and tests, sort rules, and the background samples also used by the SwiftUI debug preview).
- `abp/`: the standalone ABP package and protocol spec (shared root Bun workspace, `biome.jsonc` and `tsconfig.base.json`; `backend/` resolves it through `@agent-bridge/*` package names and the `source` condition, and `apple/` depends on `../abp/swift/AgentBridgeKit`; ABP rules are in [abp/AGENTS.md](../../abp/AGENTS.md)).

### Module layout

```text
backend/
  src/
    ops/        the single source of the interface contract (see operations.md, api.md):
      index.ts      the OPS table, all types, error names, constants clients use; the desktop imports @cove/backend/ops by package name
      define.ts     defineOp(): name, parameters and return zod, errors, scope, caller, pagination, milestone, audit
      types/        shared types, one file per domain
      node-control.ts   control frames, requests and responses between hub and node
      session.ts worktree.ts fs.ts device.ts domain.ts provider.ts task.ts push.ts request.ts
                    one file per operation group
      agents.ts model-*.ts provider-examples.ts cli-*.ts   agent aliases and picker order, model profiles, provider examples; the CLI command table and reference text behind `cove --help` and `cove --skill`
      abp-policy.ts the gateway policy table for ABP native methods; connection.ts for methods of the connection itself such as hello and watch; watch.ts for the topic table; link.ts for connection links;
                    notifications.ts for the remaining notifications and /notify events; http.ts for the HTTP entry point
      errors.ts     error name → ABP error class, whether retryable, data fields, CLI exit code
      generated/    generated artifacts (JSON Schema, exit code table), not edited by hand
    hub/        the hub role
      app.ts        the running hub (without sockets): the gateway wired to the aggregator, node control connections and links, HTTP routes; both the platform/ services and the contract tests drive it
      server.ts     puts app on a listener: HTTP to the routes, the /abp socket to the gateway, /node to the control connection, /node/link/* to links (the listener itself is platform/hub-server.ts, TLS uses the hub's own certificate)
      boot/         startup: data directory layout, startup config (config.json < environment variables < command line), identity and certificates generated on first start, migrations, admin socket lifecycle, the `cove hub` command
      http/         HTTP entry points: /healthz, /auth/* (pairing code for credentials, logout), /node/join, /install.sh, /releases/*, attachment uploads, /notify and /presence, the file panel download relay /fs/downloads/* and /node/blobs/*, and authentication for /abp, /node, /node/link/* (authenticate, then look at Upgrade)
      gateway/      connection authentication, hello, policy table execution, stamping (with stamp.ts), audit, request ids, session list view
      watch/        the change log and replay of each topic; handlers/ for each group of _cove operations (pure functions work out what to do first, then hand it to the executor); sessions/ for create, fork, resume and service switches
      auth/ nodes/ files/   pairing and credentials, node enrollment and the /node control connection (online table, request id reconciliation, link relay), attachments
      devices/      the Device the clients see (shared by handlers and the devices topic)
      domain/       the Domain the clients see, domain setting checks and initial values (shared by handlers and the domain topic)
      db/           repositories (repos/), migrations (migrations/, numbered SQL that is only added, never changed), ABP hosted storage (abp-store/), lock order (see database.md)
      modules/push/ the push module and the /notify event stream; modules interoperate only through the hub's event bus (see extensions.md)
      services/ (provider and model registry, encrypted credential storage and operations) jobs/ updates/ admin/ backup/
                    third-party services, the to-do table (see storage.md), all updates, the admin socket, backups
    node/       hub-link/ (control connection, link dial-in, outbox), launcher/, terminal-hosts/ (terminal host interface, herdr-core/ adapter; the common tests every adapter passes are in backend/test/node/terminal-hosts/; see terminals.md), terminal/ (headless xterm.js per terminal, input), hooks/ and integrations/ (global hooks, skills, agent trust and settings files), agents/, fs/, worktrees/, resources/, cli-socket/, requests/, storage/ (the node directory), update/
    cli/        command-line entry point: parses arguments and calls the local node
    shared/     schemas/ (base types shared by device, project and the local CLI), env.ts (environment variables), log.ts (structured logging and the allowlist for diagnostic codes, including link close reasons such as host_unreachable and terminal cleanup failures), clock.ts, constants.ts (constants shared across the repository), version.ts (version comparison), release.ts and release-ssh.ts (release targets and OpenSSH signatures, exported as @cove/backend/release), detached.ts (promises that aren't awaited all go to runDetached)
    platform/   wrappers for Bun-specific interfaces: Bun.serve, Bun.sql, processes, files, crypto, APNs; the local Unix RPC and backpressured line transport
  scripts/      gen-ops.ts, swift-ops.ts: generate JSON Schema, the exit code table and the Swift call table from ops/ (see operations.md)
  test/         mirrors src/ (hub/, node/, cli/, shared/, platform/), plus ops/ (table tests, including a row-by-row check against api.md), contract/ (contract tests that call each ops/ operation; the same set runs against the mock hub and a real hub), db/, support/
tools/mock-hub/ the mock hub: development only, not in the release artifacts (see "Mock hub" below)
deploy/
  install-hub.sh check-hc.sh   the hub installer (Docker or direct; writes compose.yaml for Docker); the hc check both node installers share (see deployment.md)
  docker/       Dockerfile.hub (the release hub image), Dockerfile (a hub image built from source)
  macos/        install and uninstall scripts, launchd templates for node and the hc LaunchAgent
  linux/        install and uninstall scripts, the systemd unit for node
design/usecases/  use case data shared by both ends (input → expected output), read by both the TS and Swift tests
desktop/        the Electron desktop client (TS, React, @agent-bridge/client, xterm.js; macOS first, Windows/Linux packaging later)
  src/main/          main process: one public-key-pinned WSS per domain plus /notify (after sync the main process reports whole-machine presence to /presence per domain, still while the window is closed, while the window separately reports the foreground session through ABP), client credentials (safeStorage), pairing and other HTTP, app updates, windows, native menu, notifications, whole-machine idle time
  src/preload/       a bridge that exposes only allowlisted interfaces, with no interface that can read credentials
  src/renderer/src/  split into directories by feature (sidebar, sessions, cards, composer, file panel, scheduled tasks, devices, settings…). ui/ wraps Base UI, platform/ provides the Electron interface and browser implementations used only for preview and tests.
                    data/ has one ABP engine per domain, _cove calls, Zustand stores split by area, the IndexedDB cache, and the current domain; model services subscribe per domain, redacted config and the services cursor stay in memory only, the drawer re-reads the model list on changes when open, creating a session, conversing and switching model on resume read the model menu by device and agent, and an empty subscription group falls back to ABP's model options
apple/          the native SwiftUI client for iPhone and iPad only (`project.yml` contains iOS only; `Package.swift` keeps macOS only for the local `swift test`)
  Sources/CoveKit/   domains and credentials (keychain), connections, the AgentBridgeKit engine and _cove calls, Observation models, caching, push. Generated/ holds the Swift types and call table generated from the JSON Schema of ops/
  App/               split into directories by feature: sidebar, sessions, composer, question cards/permission cards, new session, settings, devices, notification entry
  NotificationService/  the notification service extension, sharing the project-level version, build number and the transparent attachments in NotificationMarks.xcassets/ with the App
  Cove.entitlements  the APNs environment is configured by project.yml, development for Debug and production for Release. Push capability must be enabled for device and TestFlight signing
```

Pure logic modules (time, randomness, ids injected from outside, no I/O) are registered in `scripts/pure-modules.json` and checked by `check:purity`. They include `ops/`, `shared/constants.ts`, `shared/schemas/`, release targets and signature encoding (`shared/release.ts`, `shared/release-path.ts`, `shared/release-ssh.ts`), the gateway decisions (`hub/gateway/policy/`), session and input source stamping (`hub/stamp.ts`), the change log (`hub/watch/log.ts`), update round planning (`hub/updates/round.ts`), desktop release selection and integrity checks (`desktop/src/main/update-state.ts`), push routing (`hub/modules/push/policy.ts`, notification key, device notification id and time passed in by the caller), pairing and node enrollment decisions and rate limiting, the device view (`hub/devices/`), the domain view and setting checks (`hub/domain/`), backup retention and daily time, the CLI parsers and wait decision (`cli/wait.ts`), the node's control-link state machine and the session wrap-up decision at node startup (`node/terminal/startup.ts`).

### Hard module-boundary rules

- **`hub/` and `node/` never reference each other**: both may depend only on `ops/`, `shared/`, `platform/`, so the processes can be combined or separated and deployment doesn't matter; `ops/` depends only on `shared/`; `shared/` depends on no other directory. Checked by `bun run check:code` (C2).
- **`ops/` is consumed elsewhere by package name**: `exports["./ops"]` in `backend/package.json` (with the `source` condition) exports `@cove/backend/ops`, and the desktop, release scripts and mock hub reference backend code through the package's exported subpaths. Release platforms, file names, OpenSSH signature encoding and version comparison come from `@cove/backend/release`.
- **Platform interface isolation**: only `platform/` may call Bun-specific APIs directly (`Bun.serve`, `Bun.sql`, etc.); every other module programs against abstract interfaces.
- **Logic and I/O separated**: business rules (queueing, timeouts, push filtering, audit, scheduled dispatch) are written as pure state machines, with clock/randomness/ids injected from outside.
- **One copy of the Node types**: the root `package.json` pins `@types/node` with `overrides` to the major version `@types/bun` wants. Without the pin, the older version bundled with Electron would be hoisted to the repository root and override the Node types `abp/` sees, making the typecheck in `bun run abp:check` fail.

## Local development and database testing strategy

The [mock hub](#mock-hub) runs in memory. Storage tests need no Docker and leave `~/.cove/` alone. A real hub needs PostgreSQL 18. Set `COVE_DATABASE_URL`, pass `--database-url` or set `database_url` in `config.json`.

| Scenario | Database setup |
|---|---|
| Hub from source | For a disposable local database, run `docker run --rm -p 127.0.0.1:55432:5432 -e POSTGRES_USER=cove -e POSTGRES_PASSWORD=cove-dev postgres:18`. Once ready, run `export COVE_DATABASE_URL=postgres://cove:cove-dev@127.0.0.1:55432/cove` in the hub terminal. Stopping the container deletes the data. |
| Local storage tests | PGlite 0.5 by default (the Wasm build of Postgres 18, running in-process) with `pglite-socket`, so `Bun.sql` connects over the same protocol as production; each fixture's pool is set to 1 because of the single-connection limit |
| Local storage tests with PostgreSQL 18 | Set `COVE_TEST_DATABASE_URL` to a dedicated test server, installed locally or running in a container. The test role needs permission to create and drop databases. |
| Full storage tests in CI | Linux CI reruns backend tests on an isolated `postgres:18` service via `COVE_TEST_DATABASE_URL`. It covers locks, concurrent writes, migrations and crash recovery. A RAM disk keeps checkpoints fast when dropping per-case databases. |
| Production deployment | `docker compose` with the official `postgres:18` image (see [deployment.md](deployment.md)) |

The [storage fixtures](../../backend/test/db/database.ts) hand tests an empty or a migrated database in PGlite and PostgreSQL. Each Bun process prepares empty and migrated PGlite snapshots once. Each fixture gets a separate in-memory database and a temporary Unix socket. Only a nonblank `COVE_TEST_DATABASE_URL` opts into server tests, which create and force-drop isolated databases. Fixtures ignore `DATABASE_URL` and `COVE_DATABASE_URL`. With `localOnly`, they always use PGlite. The real hub's contract and push suites copy a seeded snapshot or PostgreSQL template per case and add scenario data. Upgrade PGlite 0.5.17 and `pglite-socket` 0.2.20 together because the latter pins the exact PGlite patch.

## Mock hub

Run `bun run mock-hub` to serve sample data at `https://127.0.0.1:47601` (override with `--port`). The clients have no "mock mode" branch and know only the domain address and fingerprint, so switching from the mock hub to a real hub changes only the address. Paste the `connect` link from the private `pairing.json` into an app, or use its one-time `pairing_code` in another terminal. To check without an app, copy the printed `pinnedpubkey` (the fingerprint with its `sha256//` prefix) and `credentials` path into the first two lines. Here `-k` allows the self-signed certificate while `--pinnedpubkey` verifies its key.

```sh
pin='sha256//<fingerprint>'
credentials='/path/to/pairing.json'
curl -fsSk --pinnedpubkey "$pin" https://127.0.0.1:47601/auth/info | jq .
jq '{code: .pairing_code, client: {kind: "desktop", app_version: "0.1.0", device_name: "curl", platform: "macos", os_version: "26"}}' "$credentials" |
  curl -fsSk --pinnedpubkey "$pin" --json @- https://127.0.0.1:47601/auth/pair | jq '{client_id, device_id}'
```

For a full API cross-check, run `COVE_CONTRACT_TARGET=tools/mock-hub/test/contract-target.ts bun --conditions=source test backend/test/contract` from the repository root. The [contract tests](../../backend/test/contract/README.md) exercise the mock hub in process, checking operation results, bad inputs and permissions under each supported caller identity. Separate cases check CLI responses and replays. Desktop tests use the same samples for directory import, branch and directory recreation, and sending into a running turn.

- `tools/mock-hub/` removes `pairing.json` (which also holds `dev_token`) on normal exit, including SIGINT and SIGTERM. It rate-limits `/auth/pair` by source address and stores files in memory. Desktop clients use `/notify` (409 if push is off, `_cove/connection/closing` before close) and `POST /presence` (requires a notification stream). Presence and `mark_seen` withdraw notifications. Mobile push upgrades are outside the simulation.
- The ABP development aggregator and `echo` adapter serve sessions on `/abp`. For `_cove/*`, the mock validates inputs with the Zod schemas from `ops/`, updates in-memory samples and pushes `_cove/changed`. Replaying an id that returned a one-time credential yields `result_unknown`.
- `tools/mock-hub/src/export-fixtures.ts` writes validated ABP and `_cove` snapshots to `tools/mock-hub/fixtures/` for both clients' offline tests. Each node's `node.host_id` matches the startup settings and session snapshots. Hosts and sessions share the agents' native model options.
- Use `--scenario offline-node | update-running | update-failed | backup-failed | many-sessions` or switch at runtime with `_cove/_mock/set { scenario }`. Use `_cove/_mock/set { modules }` to disable modules. Pass `latest_client` with the [/auth/info](api.md) shape to simulate offers, or `null` to clear them.

## Common gate commands

- Follow [AGENTS.md](../../AGENTS.md#gates) to choose gates. From the repository root, `bun run check` runs `typecheck`, `test`, `lint`, `lint:design`, `check:tokens`, `check:docs`, `check:boundary`, `check:code`, `check:biome`, `check:generated` and `check:purity` in order. See [checks.md](checks.md) for each rule, threshold and exception.
- `bun run desktop:dev` opens the UI in a browser (http://localhost:5180) with controls for width, theme, language and samples. `bun run desktop:app` opens the Electron window.
- Build the desktop app with `bun run --cwd desktop build`. Run only its tests with `bun --conditions=source test ./desktop/test/`. Bun matches bare filters by substring, so `bun test desktop` also picks up `scripts/release/desktop.test.ts`.
- After changing `desktop/` or `design/checks/`, run `bun run design:regress` to check the renderer (requires Python Playwright and Chromium).
- After changing `design/tokens/tokens.json`, run `python3 scripts/gen-tokens.py` to generate the desktop `tokens.css`, verified by `check:tokens`.
- `bun run abp:check`: runs all ABP checks from the root directory (including the Node smoke test, SQLite and Swift formatting).
- Swift side (in `apple/`): `swift test` and `swift format lint --strict -r App Sources Tests Package.swift NotificationService`. Notification callbacks, the home page layout and the swipe-right button are covered by iOS App hosted tests, and samples go only into the test bundle. After running `xcodegen generate`, run `xcodebuild test -project Cove.xcodeproj -scheme Cove -destination "platform=iOS Simulator,id=$UDID" -parallel-testing-enabled NO -only-testing:CoveAppTests` on an unpaired iPhone simulator.
- Enabling local commit checks: `git config core.hooksPath .githooks` (the code-to-document mapping list is in `docs/map.json`). Pre-commit runs only the few-second fast checks (static checks, typecheck, Biome, purity checks), not tests or self-tests; before pushing run the full gate `bun run check`, and CI runs everything.
- Run `bun --conditions=source test scripts/release/workflow.test.ts` to test CI path selection and release steps offline. CI runs these tests in the backend job even when only `release.yml` changes. Pushing to `fix/ci-*` verification branches runs all CI jobs and checks the document mapping per commit. See [automated checks](checks.md#github-actions-jobs) for the job breakdown and required local checks.
