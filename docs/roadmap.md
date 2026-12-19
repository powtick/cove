# Roadmap

Where Cove stands, what comes next, and the questions still open. Product scope is in [product.md](product.md) and settled decisions in [decisions.md](decisions.md). Each open question carries the date it was last reviewed; `scripts/check-docs.py` reports entries older than 30 days so they get re-checked, updated or removed. Finished items are deleted rather than marked done.

## Shipped

As of 2026-12-14, on the backend and on both the desktop and iPhone apps unless noted. Most client work has been verified against the mock hub and the contract tests; on-device acceptance is listed under [Next](#next).

- **Foundation** (2026-12-02): ABP Bridge integration, the CoveKit package and app shell, CI with design lint and backend tests.
- **Hub and node**: gateway, admin socket, pairing, aggregator, hosted store, node control connection and outbox. Sessions survive node and hub restarts because herdr-core holds the terminals.
- **Session list**: one tree per domain across devices, paged, searchable by title, repository, branch and device name, with archive and live updates.
- **Conversation**: history with paging, thinking and compaction rows, sending, queueing, interjecting and interrupting, question, permission and form cards, retry without duplicate input after uncertain delivery. Desktop also has the terminal view.
- **Session lifecycle**: create with a new worktree in one step (if the start fails, a worktree made for it is removed again as long as nothing in it has changed), close and archive, resume at the original path, in the main checkout or on a recreated branch, and fork.
- **Projects and worktrees**: import plain folders and git projects, order and remove projects, create worktrees from the new-session page, list and remove them from the CLI.
- **Adopting hand-started agents** in herdr-core terminals and in Cove's own shell sessions.
- **Attachments and `@` file mentions**; edit tool rows show per-file diffs with line numbers and page in full content up to 8 MiB per field.
- **File browser**: browse, preview and edit files on the session's device, with git status, save conflicts and file links from replies.
- **Agents working together** can create peers with an optional title, rename sessions, send messages, wait and read replies through the `cove` CLI. Clients show creation rows and incoming messages and jump between sessions.
- **Background work**: subagents, background tasks, monitors and schedules, as far as each agent supports them, with details, paging, stop actions and notifications.
- **Model providers**: provider → model registration with encrypted keys, grouped model menus, switching service or model mid-session with a recorded receipt.
- **Notifications**: APNs for iPhone and a desktop notification stream that follows presence.
- **Devices and domains**: device topology, node join, hardware-ID merging, "Update all", several domains with per-domain state.
- **One gated release workflow** ships the signed hub and node binaries, a multi-architecture hub image and an internal iOS build at one version. It includes a notarized Mac DMG by default. Hubs fetch releases automatically, and the install scripts verify downloads with OpenSSL or OpenSSH.
- **Backups**: daily backups of the database and data directory with an encrypted key bundle and retention.

## Next

- **On-device acceptance** on desktop and iPhone with Claude Code, Codex and Antigravity: the basic conversation flows, long histories, iOS backgrounding and attachments end to end; push notifications (mark size and position, banner height); agents working together on a real hub; two domains (one list across both, topologies, node join, "Update all", cross-domain notifications, colliding ids, leaving a domain); background work with all three agents; restarts with a real herdr-core.
- **On-device client update acceptance**: verify Mac in-app updates end to end after shipping a release with the updater (download, verify, restart, DMG read-only prompt, `mac=false` release with no offer) and verify TestFlight builds on iPhone opening TestFlight from Settings → About and the pairing version gate.
- **Model providers with real accounts**: switch from a subscription to a third-party provider and back, check the permission mode shown after both resumes, and check that the success row appears once and failure reasons survive a device switch or restart.
- **Windows node acceptance**: checked 2026-12-20 on a real Windows 11 x64 machine with Claude Code on an API provider: signed PowerShell installation, reinstall with a live session, Update All and rollback, joining a domain, the logon task, files, reply links, `@` search, Markdown and HTML previews, editing, the Recycle Bin, new-worktree paths, Import Project and the terminal on desktop, and reply links and files on iPhone. Still to check: Codex and agy (they need a subscription on that machine) and adopting an agent started by hand. Import Project lists the hidden legacy junctions in the home folder (`Application Data`, `My Documents`, …) that Explorer hides.
- **Restore from backup.**
- **Device info** shows each agent's hook and skill state, including name conflicts.
- **Design follow-ups**:
  - Contrast checks need the missing rules and tokens: the large-text threshold, `text2` and `text3` under increased contrast, a `termDim` token for dim terminal text, backgrounds under system materials and glass, and the backgrounds and thresholds of device labels, diff counts and status dots.
  - iPhone: check the window shell and overlays, and the scheduled-task and settings dialogs, against the spec.
  - Desktop preview: the "switching to" and "switched to" states and the switch-failure card when changing models; both cases of adopting an agent typed in a terminal; keeping a session that ends while you watch it in place until you leave; sessions of non-git projects drawn directly under the project.
  - Use "desktop" rather than "Mac" wherever the spec means the desktop client.
- **Known limits to document in the clients**: Claude Code background commands expose only a local file path, so Cove shows a task's exit code and last line but not its output; after stopping a single Monitor, Claude Code updates at once only if it has written the stop record, otherwise at the next turn.
- **Scheduled tasks**: `task/*` and `cove task`, the scheduler, run history and the client module ([schedules.md](architecture/schedules.md)).
- **IM channel**: a generic channel interface, Feishu first ([extensions.md](architecture/extensions.md)).
- **iPad**: split-view and three-column layouts and gestures, after the iPhone and desktop apps.
- **Ship the first official release** (`0.1.1`) from a green `main` commit through the protected `release` environment with `mac=false`. Check the internal iOS build on iPhone and iPad, its build number and the Mac source link in the notes, anonymous pulls of the public hub image on both architectures, and a hub install and node join with stock macOS tools.
- **Ship the notarized Mac DMG** in the next normal release and check Gatekeeper on a fresh Apple silicon Mac.
- **Public iOS app**: a public iOS distribution, so the iPhone app no longer has to be built from source.
- **Hub**: drop the retained `domain_profiles` table and its row written at domain creation in the release after the one that removed profiles ([tables.md](architecture/tables.md#domain_profiles-retained-unused)); write the audit record in the same short transaction as the operation's state ([operations.md](architecture/operations.md)); resume sessions of a removed device on another device (today `session/resume` returns `not_resumable`).

## Later

- More agents as ABP adapters arrive.
- Other terminal managers such as tmux, one terminal host adapter each.
- Assistant, memory (markdown files with an index) and todos on the hub's operation set.
- Full-text search of conversations (PostgreSQL full-text indexes, no architecture change).
- Encrypting whole backups (database dump and attachments) for backups kept on a NAS or cloud drive.
- Desktop packages for Windows and Linux.

## Open questions

- [2026-12-20] How should rewind and fork keep the loaded window when a large snapshot would exceed the 16 MiB frame limit? Consider a byte budget with older turns fetched by page, or splitting the snapshot across frames.
- [2026-12-06] **Version negotiation before the first release that does not upgrade everything in lockstep**: fix the version numbers and minimums of the ABP protocol, `_cove/*`, node and hub, and the minimum herdr-core version, so that clients and nodes that are too old are asked to upgrade (`client_outdated`, `node_outdated`) ([operations.md](architecture/operations.md#5-version-negotiation)).
- [2026-12-10] A child process started by an agent tool with `--resume <another native id>` or `/clear` may rebind its parent session. Accept the exception, or have the Bridge tell child processes apart ([sessions.md](architecture/sessions.md#how-hooks-attach-and-agents-started-by-hand)).
- [2026-12-07] **Device module and scheduled-task defaults (provisional)**: a pencil to rename next to the device name (from `device/rename`); "Updated" disappears two or three seconds after a round; a cron rule that cannot be put into words shows "cron" at the end of the row; "Export logs" in About ([modules.md](../design/modules.md)).
- [2026-12-07] **Domain connection defaults (provisional)**: the app checks the fingerprint without asking the user to compare; pasting a link connects at once and the join drawer has no "Join" button; a device already in the domain just stays in the list; a joined outdated domain stays in the main interface with cached content and "App update required" actions, while the standalone page is only for first launch and joining; a hub too old for `_cove` offers only the `cove hub upgrade` command; a client revoked from another client behaves like leaving the domain ([modules.md](../design/modules.md)).
- [2026-12-07] **File browser defaults (provisional)**: modified files in blue `gitMod`, the only blue in the interface, added and untracked in green; a resizable desktop panel; saving with ⌘S (iPhone "Done"), no autosave, one confirmation when leaving with unsaved changes; no wrapping on desktop, wrapping on iPhone; no per-turn summary card of changes; "Save as copy" names the file "name copy.ext" ([files.md](../design/files.md)).
- [2026-12-07] A temporary terminal that fails stays open with its reason, and the iPhone returns automatically after an agent login completes; both to be confirmed in the clients ([modules.md](../design/modules.md)).
- [2026-12-06] **Scheduled-task boundaries (provisional)**: no catch-up for times missed while the hub was down, only a "skipped: hub offline" record; one-off tasks pause after running; each task keeps its last 500 runs ([schedules.md](architecture/schedules.md)).
- [2026-12-06] **Chinese full-text search** (after the MVP): the official `postgres:18` image has no Chinese tokenizer; choose between `pg_trgm` and a hub image with a tokenizer extension.
- [2026-12-07] **Resuming across services**: resuming and switching models within a Codex subscription works. "Claude subscription ↔ DeepSeek" and "Codex subscription ↔ OpenAI API key" are untested for lack of keys, and resuming within a Claude subscription still needs a signed-in environment ([models.md](architecture/models.md#6-what-the-session-records-and-switching-mid-way)).
- [2026-12-07] **Folder permissions of a background `cove` on macOS**: direct reads and writes in Documents by the user agent worked in a first test; first denial, keeping an existing grant across upgrades, which process the node → Herdr Core → agent chain is authorized as, re-authorization, and other protected folders are untested ([deployment.md](architecture/deployment.md#macos-folder-permissions)).
- [2026-12-09] **herdr-core behavior to measure**: how a Cove client resizing the terminal coexists with a user's TUI on the same terminal (hc lets the last active client set the size); side effects of hc answering Claude Code's Kitty keyboard query; which `herdr.space` and `herdr.tab` labels place terminals in herdr-app spaces by directory; whether a signed-in Antigravity started by hand emits a hook Cove can attribute; memory and multi-day stability with 20 or more sessions ([terminals.md](architecture/terminals.md)).
- [2026-12-06] **Nodes on NAS systems and software routers**: whether `cove node` (Bun single file, hc, autostart without launchd or systemd) and the three agents install and run on common NAS systems and OpenWrt-style routers.
- [2026-12-06] **Changing the recovery key**: whether to allow replacing it on a running hub when a passphrase is forgotten or a random key may have leaked (later backups use the new key, older ones still need the old) ([storage.md](architecture/storage.md#recovery-keys)).
- [2026-12-05] **Interface details to settle**: whether tool rows keep the "Edited N files +84 −12" summary; keeping a finished session in place while it is open; attachment entry, count limit and image compression; keeping new-session drafts and the details of the target bar; how the sidebar layers branches; whether the "done" and "error" notification toggles also push; whether SwiftUI's `.environment(\.locale)` switches language instantly on a device.
