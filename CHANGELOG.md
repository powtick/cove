# Changelog

All notable changes to Cove are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

A release tagged `vX.Y.Z` ships the signed `cove` binaries, `install-hub.sh`, the `cove-hub` image, the iOS app
and, by default, the Mac app at the same version. Cove uses `0.x.y` during beta.
See [docs/releasing.md](docs/releasing.md#version-numbers) for versioning and release steps.

## [Unreleased]

## [0.1.2] - 2026-12-15

### Added

- The notarized Mac app (DMG). The code is otherwise the same as 0.1.1.

## [0.1.1] - 2026-12-14

This first public release has no Mac app. [Build it from source](README.md#build-from-source).

### Added

- Hub (`cove hub`): one per domain, stores the domain's data in PostgreSQL 18, serves TLS with a pinned
  self-signed certificate, pairs clients with one-time codes, and checks every request in one gateway.
- Node (`cove node`): runs Claude Code, Codex and Antigravity sessions through the Agent Bridge Protocol
  adapters, keeps terminals in herdr-core (`hc`) so sessions survive node restarts and upgrades, and adopts
  agents started by hand in a terminal manager.
- `cove` CLI for people and agents: create, message, read, wait for, interrupt, close and resume sessions
  across the domain, and manage worktrees.
- Desktop app (Electron, macOS, source only) and iPhone app (SwiftUI): session tree by repository and branch,
  conversation with cards for questions and permissions, terminal on desktop, file browser, attachments,
  background agents and tasks, model providers, device module, several domains, notifications.
- One gated workflow ships signed hub and node binaries, the hub image and the internal iOS build at one
  version. The hub fetches new releases from GitHub and verifies them. When you start an update it updates
  itself and every node together. `install-hub.sh` installs a hub with Docker Compose or directly, anonymously
  by default, and the install scripts verify what they download.
- Third-party notices travel with every binary, image and app; `cove notices` prints them.
- Daily backups of the hub's database and data directory. Private keys, `master.key` and the database
  password are encrypted with a recovery key; the database dump and attachments are not. Restoring is not
  available yet.

[Unreleased]: https://github.com/powtick/cove/compare/v0.1.2...HEAD
[0.1.2]: https://github.com/powtick/cove/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/powtick/cove/releases/tag/v0.1.1
