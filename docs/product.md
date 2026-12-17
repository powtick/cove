# Product definition and scope

Cove is a personal agent workbench. It lets you see and drive the Claude Code, Codex and Antigravity sessions running on your own devices, from an Electron desktop app (macOS first, Windows and Linux later) and a native iPhone app. On the desktop you can switch between a session's conversation and its terminal; on iPhone the app shows the conversation. Sessions on the device in front of you and sessions on remote devices take the same path and are treated the same way.

The iOS app is native SwiftUI. The first release targets iPhone and the desktop; the app also builds for iPad, but iPad layouts (split view, three columns) come later.

Communication and session translation are built on the [Agent Bridge Protocol](../abp/README.md) (ABP, a standalone package in `abp/`). The interface skeleton is in [design/README.md](../design/README.md); how the system is split and built is in the [architecture overview](architecture/overview.md).

## Principles

- **Build the foundations completely, once.** Hub-side capabilities that would force rework if added later (the operation model, delivery guarantees, caller identity, operation audit) are designed in from the start.
- **Keep product features lean and grow them with use.** Presentation and convenience features start minimal and are filled in as real use shows what is missing.
- **Stay within bounds.** Cove provides communication and operations only. It has no built-in orchestrator, hierarchy limits or permission caps that would conflict with users orchestrating their agents themselves.

## Core concepts

- **Domain**: a set of mutually trusted devices that forms an isolation boundary (say, domain A and domain B). Domains never connect to each other and share no data. A client can join several domains and shows them together: one session list, one task list, one devices page and one search across every joined domain, each row under its domain and acting on its own hub. Domains are never merged: their data, connections and sign-in stay separate.
- **Devices and roles**: a **device** is a physical device (a Mac, a Linux server, a Windows PC, an iPhone, an iPad). **Hub**, **node** and **client** are roles a device takes on, and one device can hold several. Each domain has one always-on device as its **hub**, which keeps all of the domain's data and handles aggregation, pairing, push and forwarding. Devices that run agents are **nodes**: they translate locally, host terminals and do I/O, and keep no local database; a device can be a node in only one domain. A device with the Cove app installed and paired into a domain is a **client**, and can be connected to several domains at once. See [Devices and roles](architecture/overview.md#devices-and-roles).
- **No user accounts**: a domain belongs to whoever set up its hub, with no user profile, name or avatar. There are no members, no sharing and no shared devices; a new client joins with a pairing code only, with no password or login (see [Pairing and authentication](architecture/deployment.md#pairing-and-authentication)). Different people use different devices or domains.
- **Sessions and terminals**: a session has a structured conversation view and a native terminal view (desktop only), both backed by the same process. The terminal is owned by a terminal manager (currently herdr-core); Cove is not tied to any one terminal manager. Agents the user starts by hand inside the terminal manager are adopted as sessions through a global hook (see [Terminal hosts](architecture/terminals.md)).
- **Between agents**: all sessions are peers. An agent in a session can use the command line to operate every session in its domain and message them; there is no parent-child relationship and no automatic reporting. The commands are in [Between agents](architecture/agent-comms.md).

## MVP scope

- **Windows node**: `cove node` also runs natively on Windows x64 on top of herdr-core (`hc`), with named-pipe IPC, a per-user logon task, global hooks and agent adoption. Windows hubs, release binaries and installers, file-panel operations, worktrees and self-update are not provided yet.
- **Multiple domains and devices**: everything is organized by domain: set up a domain, add nodes, pair clients. A device module draws the hub, nodes and clients per device, with resource usage, installed agents and online state. "Update all" updates the hub and every node in the domain. Settings → About shows the installed app version and updates the app when a newer build is available (in-app on Apple silicon Mac releases, or through TestFlight on iPhone).
- **Session list and navigation**: one list, domain → device → repository → worktree → session, across every joined domain, with an optional Pinned section on top; the order and pins are each client's own.
- **Search**: session titles, repositories, worktrees, devices and domain names, across every joined domain.
- **Three agents**: Claude Code, Codex and Antigravity (`agy`), all connected through ABP adapters. Adding an agent means adding an adapter; product code never branches on agent names.
- **Hub modules you can switch on and off**: push and backups, switched per domain in the hub config; scheduled tasks and IM channels (Feishu/Lark first) are [planned](roadmap.md#next). Clients show pages only for the modules that are on (see [Extensions](architecture/extensions.md)).
- **Model access**: an agent uses its own subscription login (credentials stay on the device) or a third-party service the user registers (the key is stored encrypted on the hub and sent only when a session starts). The device module can install agents and log in to them, and a running session can switch service and model (see [Model access](architecture/models.md)).
- **Conversation and terminal**: read messages; send, queue, interject and interrupt; answer question and permission cards; on the desktop, use the native terminal view.
- **Reviewing changes**: every tool row expands in place to its content, and an edit tool row expands to that edit's diff (from ABP `diff` content blocks); clients fetch up to 8 MiB per field and mark anything longer as incomplete. There is no aggregate diff view, no comments and no commits; the git markers in the file panel show which files changed overall.
- **File panel**: on both platforms, browse files on the device the session runs on, preview them and make small edits (CodeMirror 6 on the desktop, the system text view on iPhone), with uncommitted changes marked from git (see [File panel](architecture/files.md)).
- **Attachments and @ files**: messages can carry images and ordinary files (ordinary files up to 500 MiB by default). Images are passed in the way the agent takes images; for ordinary files only the path goes to the agent, which decides how to read it. Typing `@` in the composer picks an existing file on the agent's device.
- **Session lifecycle**: create; close (the session moves to the archive automatically, and the agent's original records are kept); an abnormal process exit counts as a close; resume.
- **Projects and worktrees**: an imported project can be removed from the list. Removal only drops the registration: the directory on disk and archived sessions stay, the project can be imported again, and resuming an archived session registers it again. It is refused while the project still has open sessions. The command line can create, list and delete worktrees by hand. The app only creates them (on the new-session page) and never deletes them, and the list shows only worktrees that have sessions. Nothing is ever cleaned up automatically, with one exception: when creating a session fails, a worktree that was just created for it and not yet touched is taken back.
- **Plain terminals**: you can open a plain terminal in any checkout from its menu; a terminal is no conversation and is never listed, and the same menu reopens the ones running there. Starting `claude`, `codex` or `agy` in it makes an agent session on the same terminal, listed like any conversation; when the agent exits, the terminal is a plain shell again (see [Terminal hosts](architecture/terminals.md#6-adopting-agents-the-user-starts-in-the-terminal-manager)).
- **Communication and operations between agents**: within a domain and across devices: create, rename, send, read, wait, list, interrupt, close, resume, answer cards, send keys, and follow the event stream.
- **Scheduled tasks** ([planned](roadmap.md#next), not available yet): the hub will start a new session or message an existing one on a time rule (daily, weekdays, weekly, every N, once, or cron, with a time zone). Tasks can be paused, run now and duplicated, and keep a run history (see [Scheduled tasks](architecture/schedules.md)).
- **Automatic backups**: the hub backs up its database and data directory every day, keeping daily and weekly copies. You can back up on demand, and a failure is flagged on the hub in the device module. The private keys, `master.key` and the database password go into a bundle encrypted with the recovery key, chosen when the hub is set up: a random key shown only once, or a passphrase. The database dump, the attachments and the public certificate are stored unencrypted, and the recovery key itself is not in the backup. Restoring from a backup is [planned](roadmap.md#next) (see [Storage](architecture/storage.md#automatic-backup-and-failure-recovery)).
- **Notifications and settings**: system notifications on phone and desktop. Tapping one opens the session to deal with it; notifications carry no actions. There are three kinds (needs attention, done, error), each switched on or off per client. While you are at the desktop, only the desktop alerts; the phone is notified only after 3 minutes with no activity and the item still not handled. Settings has three pages: General (appearance, new-session defaults and so on), Notifications and About, all about this app. Devices and the domain as a whole are managed in the device module; diagnostics and the operation log are on the command line only.
- **Languages and two clients**: English and Simplified Chinese from the start, switchable instantly. The desktop client is an Electron app (macOS first; Windows and Linux packages later). The mobile client is native SwiftUI, as complete as the desktop and designed to each platform's own conventions.

## Out of scope

- **A browser web client**: the desktop client is a desktop app only; there is no web version.
- **Links between domains, relays and built-in tunnels**: no data sync between domains, no public relay, SSH tunnel or tunnel built into the client. Getting devices to reach each other is up to the user (for example Tailscale, or port forwarding plus a domain name).
- **Product modules beyond the MVP**: no assistant, memory, multiple users (a domain has one user), code review (no comments on diffs, no staging or committing in the app) or full-text search of conversations.
- **Agents outside a terminal manager**: agents not running in any terminal manager (for example started directly in iTerm) are not discovered, adopted or notified about, and Cove does not affect how they run.
- **Built-in orchestration limits**: no parent-child nesting, orchestration graphs, task boards, automatic reporting, caps on round trips or wake-ups, or caps on creating sessions.

## After the MVP

- More agent adapters as ABP evolves.
- Assistant, memory (markdown files plus an index) and to-dos, built step by step on the hub's single set of operations.
- Full-text search of conversations (a Postgres full-text index; no change to the architecture).
- Other terminal managers such as tmux (one terminal-host adapter each).
- Progress and open questions are tracked in the [roadmap](roadmap.md).
