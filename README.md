<p align="center"><img src="docs/assets/cove-icon.png" width="88" height="88" alt="Cove"></p>
<h1 align="center">Cove</h1>
<p align="center">See and drive the coding agents on all your computers from your desktop and your iPhone.</p>
<p align="center">
  <a href="https://github.com/powtick/cove/actions/workflows/ci.yml"><img src="https://github.com/powtick/cove/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
  <a href="https://github.com/powtick/cove/releases/latest"><img src="https://img.shields.io/github/v/release/powtick/cove" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/powtick/cove" alt="MIT license"></a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/desktop-dark.png">
  <img src="docs/assets/desktop-light.png" alt="The Cove desktop app: sessions grouped by repository and branch, a Claude Code conversation with tool rows and a permission card">
</picture>

> **Cove is in beta.** Anything may change before 1.0, including commands, the protocol and the stored data.

## What it is

Cove is a personal workbench for coding agents. Claude Code, Codex and Antigravity keep running in terminals on your Macs and Linux computers. Cove gathers their sessions into one list, grouped by repository and branch, and lets you read, answer and steer them from an Electron desktop app (macOS) or a native iPhone app. Sessions on the computer in front of you and on your other devices take the same path. Cove is for one person: there are no accounts, only devices you pair.

- One session tree across your devices; several separate domains if you want them.
- Question, permission and plan cards. Queue a message, steer a running turn, or interrupt it.
- On the desktop, switch between the conversation and the terminal without leaving the session.
- New sessions in fresh git worktrees, per-file diffs, a file browser, attachments and `@` file mentions.
- Subagents and background work, as far as each agent supports them; third-party model providers alongside subscriptions.
- Agents create and message each other through the `cove` CLI.
- Notifications (iPhone push needs an APNs key on the hub), signed hub and node releases updated together with one action, daily backups.

## Supported agents

| Agent | Latest tested | Differences |
|---|---|---|
| Claude Code | 2.1.353 | Messages to a single subagent; monitors; stops background tasks one at a time; subscription or third-party providers |
| Codex | 0.179.0 | Its asynchronous questions are answered with a normal message, not a question card; background tasks stop only all at once; goals are disabled in new chats (`/goal` selects a model for persistent mode); subscription or providers configured in `config.toml`; adopting a hand-started session needs `codex --no-daemon` |
| Antigravity (`agy`) | 1.6.0 | Schedules; stops background tasks one at a time; sub-agents cannot ask questions; Google sign-in only, no third-party providers; adopting a signed-in, hand-started session is not yet verified |

Each version passed its adapter's recorded scenarios with some skipped and is still marked for review (`abp/adapters/*/verified.jsonl`). Plain shell sessions work too. Agents connect through [Agent Bridge Protocol](abp/README.md) adapters, so support depends on capabilities, never on agent names.

## How it works

```mermaid
flowchart LR
  D["Desktop app (Electron)"] -- "WSS, pinned TLS" --> H
  P["iPhone app (SwiftUI)"] -- "WSS, pinned TLS" --> H
  H["Hub: cove hub + PostgreSQL<br/>one per domain"]
  N1["Node: cove node<br/>ABP bridge and adapters"] -- "outbound WSS" --> H
  N1 --> T["herdr-core terminals"] --> A["claude · codex · agy"]
```

A **domain** is a set of devices that trust each other. Its **hub** (an always-on Mac or Linux computer, in Docker or installed directly) stores everything and is the only thing clients talk to. Every computer that runs agents is a **node**: it translates agent output into the protocol, keeps terminals in [herdr-core](https://herdr.dev/core/) (`hc`) so sessions survive node restarts and upgrades, and connects out to the hub. Details: [architecture overview](docs/architecture/overview.md).

## Quick start

Read the [security model](#security-model) first: a node runs agents as you, may install herdr-core, and adds Cove's hooks and a `cove` skill to each installed agent's global configuration.

1. **Install a hub** on an always-on Mac (logged in to its desktop) or Linux computer (systemd user services; the script enables linger) with Docker Compose v2, curl, jq and OpenSSL:
   ```sh
   curl -qfsSL --proto '=https' https://github.com/powtick/cove/releases/latest/download/install-hub.sh -o install-hub.sh
   bash install-hub.sh --domain Home
   ```
   Docker keeps the hub state and PostgreSQL in separate named volumes. The deployment files live in `~/.cove/hub-docker/`. A direct install uses `~/.cove/hub/` and an existing PostgreSQL 18 (`COVE_DATABASE_URL`, with that version's `pg_dump` on the `PATH` for backups). Use `--dir` to choose the deployment directory ([options](deploy/README.md)). Save the recovery key from the private `setup.txt` there. It also contains a node install command and a one-time join code.
2. **Join the hub's own computer as a node**: run the install command from `setup.txt` on it and enter the join code. Join codes work once and expire after 10 minutes; if it expired, run `cove hub setup` on the hub again (the same way as the pairing command below) for a new one.
3. **Install an app and pair it.** On **Mac** (Apple silicon, macOS 26 or later), check the [latest release](https://github.com/powtick/cove/releases/latest). If it includes `Cove-X.Y.Z-arm64.dmg`, download it and its `.dmg.sha256`, run `shasum -a 256 -c Cove-X.Y.Z-arm64.dmg.sha256`, open the DMG and drag Cove to Applications. Otherwise [build from source](#build-from-source) with [`bun run desktop:dist --local`](docs/architecture/deployment.md#building-the-apps). The **iPhone** app has no public download yet. [Build it from source](docs/architecture/deployment.md#building-the-apps). For a **pairing link**, run the last command the installer prints, `docker compose -f ~/.cove/hub-docker/compose.yaml exec hub cove hub pair` or `~/.cove/hub/runtime/cove hub pair --data ~/.cove/hub` for a direct install. Open the link within 10 minutes. It works once, so run the command again for a new link.
4. **Add other nodes** from the app: open the device module, choose **+ Add** under Nodes and run the command it gives you on the new computer.

The hub checks GitHub for new releases. **Update all** in the app updates the hub and every node together. Release Mac builds update from **Settings → About** using verified packages cached on the hub, TestFlight iOS builds open TestFlight from **Settings → About**, and each app prompts when a hub requires a newer version.

## Build from source

Use [Bun](https://bun.sh) 1.4, Node 24 or later (CI runs ABP's Node checks on 26), Python 3, git and OpenSSL. The backend runs on Linux or macOS. To [package the app for your own Apple silicon Mac](docs/architecture/deployment.md#building-the-apps), run `bun run desktop:dist --local` after `bun install --frozen-lockfile` below. Open the DMG it writes under `desktop/dist/<package>/` and drag Cove to Applications. Local packaging uses built-in macOS tools. Notarization also needs the Command Line Tools for Xcode or full Xcode. For iOS, install [XcodeGen](https://github.com/yonaskolb/XcodeGen) and an iPhone simulator with an iOS 26 or later runtime for local testing. Archiving requires Xcode 27 because Swift 6.3.3 in Xcode 26.6 crashes during the archive. The release workflow selects Xcode 27.2 on GitHub's `xcode-27` runner. Install Bash and jq for `bun run check`, Python Playwright and Chromium (`python3 -m pip install playwright && python3 -m playwright install chromium`) for `bun run design:regress`, and `swift format` for `bun run abp:check`. A real hub and node need PostgreSQL 18 and herdr-core 0.1.23 or later. See the [version table](docs/architecture/development.md).

```sh
git clone https://github.com/powtick/cove.git
cd cove
bun install --frozen-lockfile
git config core.hooksPath .githooks      # fast checks before each commit
bun run check                            # typecheck, tests, lint and doc checks
```

Tests use an in-process PGlite database. Only a non-empty `COVE_TEST_DATABASE_URL` points them at a PostgreSQL 18 server, where they create and force-drop throwaway databases, so set it only to a dedicated test server; they ignore `DATABASE_URL` and the hub's `COVE_DATABASE_URL`. To try the apps, run each of these in its own terminal from the repository root:

```sh
bun run mock-hub       # development hub with sample data on https://127.0.0.1:47601
bun run desktop:app    # the desktop app, live reload
bun run ios:sim        # the iPhone app in a simulator
```

The mock hub prints the path of a private `pairing.json`; paste its one-time `connect` link on the app's first-launch screen, and pair the other app with a new link from **Pair Client** in the first app's device module. The mock hub can run next to a real hub on port 47600. For the iPhone app's own tests run `swift test` in `apple/`. To run a real hub and node from source, have an [empty PostgreSQL 18 database](docs/architecture/development.md#local-development-and-database-testing-strategy), herdr-core and a signed-in agent ready, as the same OS user. Start `bun --conditions=source backend/src/cli.ts hub run` with `COVE_DATABASE_URL` set; in a second terminal run `bun --conditions=source backend/src/cli.ts hub setup --domain Home --join-local`, keep the recovery key and pairing link it prints, then start the node with the `node run` command it prints (for example `bun --conditions=source backend/src/cli.ts node run --hub-data-dir "$HOME/.cove/hub"`). A hub run from source has no release key, so it does not fetch releases. More in [deployment.md](docs/architecture/deployment.md#pairing-and-authentication); the rules and gates for changes are in [AGENTS.md](AGENTS.md).

## Security model

Cove assumes one person controls every device in a domain. Every paired client and every agent running in a session can operate every session in the domain, and agents run with your account's access. When you don't pick a permission mode, a new session uses the agent's full-access mode. The hub serves TLS with a self-signed certificate whose key clients and nodes pin; pairing and join codes are single-use and expire after 10 minutes. Installed hubs and nodes verify every signed release, and the install scripts verify the binaries they download (with OpenSSL, or `ssh-keygen` where OpenSSL lacks Ed25519); a Docker install uses the pulled hub image without checking it against the release signature. Backups encrypt only the key bundle; the database dump and attachments are stored unencrypted. Installing a node may install herdr-core and adds a hook entry and a `cove` skill to each installed agent's global configuration (`~/.claude/settings.json`, `$CODEX_HOME/hooks.json` and its trust records in `config.toml`, `~/.gemini/config/hooks.json`), keeping your other entries and a backup; uninstalling removes only Cove's entries. Read [SECURITY.md](SECURITY.md) before exposing a hub beyond your network, and report vulnerabilities there.

## More

- **Documentation**: [docs/README.md](docs/README.md) indexes everything; [roadmap](docs/roadmap.md), [decisions](docs/decisions.md), [design](design/README.md).
- **Agent Bridge Protocol**: [`abp/`](abp/README.md) is a standalone protocol package with its own spec, TypeScript packages, adapters and Swift client. It does not depend on Cove and can be used on its own.
- **Contributing**: [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md). Please follow the [Code of Conduct](CODE_OF_CONDUCT.md). To ship your own build of the hub, nodes and apps, see [Publishing your own build](docs/releasing.md#publishing-your-own-build).
- **License**: [MIT](LICENSE). Third-party components: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md); `cove notices` prints them offline.
- **Trademarks**: Claude Code, Codex, Antigravity and the platform names and logos belong to their owners; Cove is not affiliated with them. See [TRADEMARK.md](TRADEMARK.md).
