# Changelog

All notable changes to Cove are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

A release tagged `vX.Y.Z` ships the signed `cove` binaries, `install-hub.sh`, the `cove-hub` image, the iOS app
and, by default, the Mac app at the same version. Cove uses `0.x.y` during beta.
See [docs/releasing.md](docs/releasing.md#version-numbers) for versioning and release steps.

## [Unreleased]

### Added

- In-app client updates on Apple silicon Mac releases: Settings → About shows the update control when a hub caches a newer verified desktop package, with amber update dots (on About when available, and also on the Settings avatar when required), "Update App" actions on app-outdated notices, and direct updates from the pairing version gate. Existing 0.1.3 Mac installs need one manual DMG upgrade to a build containing the updater before in-app updates take over.
- TestFlight update prompts on iPhone and iPad builds: Settings → About and the pairing version gate open TestFlight (falling back to the TestFlight App Store page) when a hub announces a newer iOS version or requires an update, with matching amber dots and "Update App" actions on app-outdated notices.

### Changed

- The bridge is verified against agy 1.5.32. Finished background commands leave the running list and show
  their exit code even when agy truncates long output.

## [0.1.3] - 2026-12-16

### Added

- `cove` CLI errors end with a `hint:` line (a `hint` field with `--json`) that says what to do next, and
  print the reasons an agent cannot run.
- The hub and node log connection events: control connections opening and closing, and why the aggregator
  closed a client, a leg or an upstream.

### Changed

- Session status sits at the end of each row on both clients, as a color or a spinner with no text: a turning
  arc while running, an amber dot when the session needs you, red after an error, green when it finished and
  you have not looked yet. A seen session shows nothing and fades its agent mark; an unreachable device shows
  a hollow ring. Rows no longer show a time.
- Creating, resuming or forking a session without a model service fails at once with `agent_unavailable`
  when the agent is not installed or not signed in on that device, before any worktree is created. Cove never
  reuses the calling session's service; pass `--service` to use one.
- The bridge is verified against Claude Code 2.1.348, Codex 0.177.4 and agy 1.5.31, including Claude Code's
  lowercase key hints in permission and question prompts and Codex's Plan mode under a wrapped title.

### Fixed

- Switching back to a recent conversation on desktop and iPhone shows its history at once, keeps the reading
  position and replays only the events missed meanwhile.
- A session whose create acknowledgement was lost is recovered from its hosted summary: it shows up in
  `cove ls` and `cove get`, and `cove request get` returns it.
- The hub answers pings on its internal aggregator connection, which was closed after 60 idle seconds.
- `cove worktree rm <name>` finds the worktree by name in the current repository.
- Piped CLI output, such as `cove get --json | jq`, is no longer cut off at about 64 KB.
- On iPhone, joining a domain from Devices now returns to the new domain's home screen after pairing.
- The iPhone app no longer drops its hub connection when one message is over 1 MiB; it accepts messages up
  to the hub's 32 MiB limit.
- Completed and cleared goals no longer stay above the composer, for every agent.
- On iPhone, opening a session while the hub connection is not ready no longer leaves the page stuck on
  "the hub didn't respond": it finishes opening once the connection is back, retries a lost request once, and
  offers Retry in place when the open really fails.
- The iPhone app notices a dead hub connection: a failed send drops the connection and reconnects, a socket
  silent for 40 seconds is replaced, and returning to the foreground checks the connection and redials at once
  when it is gone.
- A message with an image sent to a working Claude Code session is delivered instead of staying "sending"
  and blocking every later message.
- Stopping a background task in Claude Code 2.1.346 and later works with its lowercase task panel, and a
  task panel that Cove opened is always closed again.
- An input the agent took but never acknowledged no longer blocks the queue: after 10 minutes, or as soon as
  it can no longer match, it is marked unknown (`taken_unmatched`) and the next message is sent.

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
