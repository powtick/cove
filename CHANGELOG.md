# Changelog

All notable changes to Cove are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

A release tagged `vX.Y.Z` ships the signed `cove` binaries, `install-hub.sh`, the `cove-hub` image, the iOS app
and, by default, the Mac app at the same version. Cove uses `0.x.y` during beta.
See [docs/releasing.md](docs/releasing.md#version-numbers) for versioning and release steps.

## [Unreleased]

### Fixed

- Taking back a long letter with a picture that waits in Codex works. Before, the letter stayed in the input box and held up every letter after it.
- A session stays stoppable while it waits for you. The stop button is there next to a question or permission card too, as long as you have typed nothing, and a question that waited half an hour no longer turns the session’s state into “unknown”.
- After an upgrade sessions can be used again much sooner. Reading their history again took three minutes with several open sessions.

## [0.1.30] - 2027-01-02

### Fixed

- A message sent to a working agent is no longer lost from view in these cases, and its sender gets the result: Codex joins several queued messages into one after an interrupt, a long draft hides part of the Codex queue, or a Claude Code message carries many screenshots. Claude Code results with many images are shown again too, without the images that do not fit.
- When you stop a session or take back a letter that waits there, the session that sent it is told. Before, it went on waiting for a result.
- Closing a session that finished its work no longer sends “failed” reports to the session that gave it the work. If Cove cannot tell what became of a letter when its session closes, the sender gets one report that says so.
- When a session passes a local file path without uploading the file after a Cove upgrade, the error now tells the agent how to retry.
- On iPhone and iPad, “New Session” above an event's message box is easier to press. Before, a press just beside it, or on the upper edge of the box, opened the environment.
- On iPhone and iPad, the corners of the inbox's three tabs and of its type menu are no longer cut off.

## [0.1.29] - 2027-01-02

### Added

- Sign in to multiple accounts in one plugin. Manage each account separately, filter events and automations by account, and see which account a request uses. iPhone and iPad can also try tools and read plugin logs.
- Import Project takes a path: type one at the top to open that folder, on the computer, iPhone and iPad. “New Project…” makes a new folder where you are and selects it.
- Topics can be put in order: hold and drag a card on iPhone and iPad, drag or press ⌥↑ and ⌥↓ on the computer. New topics come first.
- On iPhone and iPad, Add Repository has a “Done” button that returns to the page you came from.

### Changed

- Topic cards on iPhone and iPad are all the same height and show the main conversation: its last words and when they came. Swipe a card left to replace its main session or dissolve the topic.
- A finished result leaves Unread in the inbox once you have looked at its session, on any device and from any page. Before, it stayed until you ticked it off or wrote there. What needs action and what you put off for later stays.

### Fixed

- Show a plugin’s startup failure and Restart even before the first account signs in. Keep the current event page visible when changing accounts.
- The iPhone and iPad app no longer freezes, and is no longer closed by the system, when a message field or the file editor takes or gives up the keyboard.
- On iPhone and iPad, the first message of a new session or topic is sent from the page you wrote it on. Before, another page was pushed over it.
- On iPhone and iPad, pressing a card or a row in a group lights all of it, up to its rounded edge.
- On iPhone and iPad, sending a message to a sub-agent closes the keyboard, as in the main conversation.
- When a session temporarily refuses a message or an answer and says to try again, the desktop, iPhone and iPad keep sending for up to five minutes. If the session is still recovering, the message or answer stays with an explanation. An uncertain delivery is never resent automatically.
- Closing or deferring a question you can answer later now keeps it closed across devices. You can still answer from the conversation or open the row in Later. Answering one question keeps the others available. A message queued before a question leaves it open. Once you send an ordinary message in a session, earlier questions the agent asked while continuing to work leave the inbox, including those put off for later.
- On a device's first use of agy, its second startup page (terms and data use) stays as a card to answer. It was cancelled as soon as the first was answered, and your message waited for good.
- Writing your own reply to a Claude Code question that has waited a while, choosing several answers or skipping it works again. The question no longer stays open and blocks the session, and long replies go through too.

## [0.1.28] - 2027-01-01

Version 0.1.27 was a test build and was not published.

### Added

- A plugin's tool can ask before it acts. The request is a card under Needs Action in Inbox, with the plugin's icon, and shows what is about to happen, such as the recipients, subject and text of a mail. Approve it, reject it or say what to change, on the computer, iPhone or iPad. A request in the plugin's own words can also offer choices.
- Plugin tools can take files from the device an agent works on. Every file is on the card, and opening one shows the exact copy that will be used, whatever happens to the original meanwhile.
- A plugin's page lists its events of the last 30 days, page by page and by type and source. Put in Inbox decides per type which of them you have to handle: those are under Needs Action, count on the icon and notify you. It is off until you turn it on. What the connected account did itself never comes in.
- From an event's card, ask an agent to handle it in a new or existing session or topic, without leaving Inbox. The card then leads to that session.
- An automation can start when a plugin receives an event, not only by time.
- On the command line: `cove task create --event` for such automations, `cove create --event` and `cove send --event` to hand events to an agent, `cove send --topic` to write to a topic, and `cove plugin inbox` to set what comes into Inbox.
- `cove help <command>`, or a command followed by `--help`, prints everything about that command with its errors.

### Changed

- In a topic's tree, on the computer and on iPhone, the main session reads “Main conversation”, or the name you gave it, in full color even while it is idle. It is no longer marked as the current one; only the other session you are looking at is. Every row still shows where it works.
- The `cove` skill is a fifth of its former length, so agents that open it spend far less of their context on it. It explains the commands sessions use and names the rest. Operations, errors and exit codes moved to `cove help call` and `cove help errors`.
- The bridge is verified against agy 1.6.7. It recognizes the lowercase key hints in agy's dialogs and panels, and approval prompts that name a sub-agent's role.
- The bridge is verified against Codex 0.180.0. Ultra and Persistent can be chosen on the models that have them.
- The bridge is verified against Claude Code 2.1.358.

### Fixed

- New topics no longer get empty `plans`, `conclusions` and `outputs` folders in their main repository.
- On iPhone at the largest text sizes, titles and places in a topic's tree wrap instead of being cut down to a few letters.
- Changing the reasoning effort of an agy session no longer falls back to High without a word, also in a session you started by hand.
- A background command that agy cancels when you stop it or leave shows as cancelled, not failed.
- Stopping Codex's background commands is recognized while Codex shows its weekly limit warning.
- On Linux, single background tasks of Claude Code can be stopped and its sub-agents messaged.
- Trusting a folder in Claude Code no longer marks the start of the session as cancelled.

## [0.1.26] - 2026-12-31

### Added

- Every topic has a folder of its own, its main repository, on the main session's device: instructions for the main session and a progress file it keeps, so a new main session can take over. When another device takes over the main session, the folder is copied there.
- A topic keeps a list of the repositories it works in, each with a note on what it is for. Open it from the topic's menu, on the computer and on iPhone, and import a new folder from there.
- A session sent out with `cove create` reports back to the session that sent it when it is done, fails or needs an answer. Add `--report off` for work whose result is not needed.
- The main session of a topic is told which topic it leads and where its repositories are.

### Changed

- You can set a relay address on the hub. Cove tries direct connections first and automatically returns to them when available, after transfers and pending writes finish. Devices that can still reach the hub keep their pairing.
- The description of a plugin's skill reaches agents only as part of the skill. It no longer stands in front of the plugins' tools as well. Codex, which lists many skills by name only, may therefore need a line in your own `AGENTS.md` to use a plugin unasked.

### Fixed

- Computers remember the hub’s new addresses after it restarts, even when the old address still works.
- A computer that catches up after a failed update now clears its error and counts toward the completed updates, even after the hub restarts.
- An agy session that is still loading when it starts no longer loses its first message: Cove checks that the message is in agy's input box before sending it. A message Cove cannot confirm stays visible as unconfirmed, and the messages after it still go out instead of waiting until someone steps in.

## [0.1.25] - 2026-12-30

### Changed

- A computer that runs agents tries all of the hub's addresses at once and keeps the first that answers, as the apps do. Everything between it and the hub then uses that one address until the connection is lost; in the apps too, files and notifications no longer look for an address each time. At home that is the local network, away from home whatever gets through.

### Fixed

- A computer on the same network as the hub no longer downloads updates and attachments over a slower outside address. An update whose download breaks off goes on where it stopped instead of failing.
- A computer notices within about a minute that its connection to the hub is dead, for example after changing networks.
- When a computer's update fails, its page says why: the download, the check of the file, or the installation.

## [0.1.24] - 2026-12-30

### Fixed

- On the computer, the inbox's tabs (Needs Action, Unread, Later) can be pressed: they stood in the strip that moves the window, which took every click. The page's name and tabs now stand below that strip, as on the other pages.
- New Topic: with a name written, the button is ready. “New Session” is chosen to begin with and “Next” goes on to the new-session page; with an existing session chosen the button is “Create”. The new-session page shows the topic's name as its title instead of asking for it again.
- On iPhone and iPad, the sessions of a topic are shown in cards, like the topics themselves. The row “Closed” no longer lies on a black band.
- On iPhone and iPad, whatever you tap lights up: rows, buttons and the rows of every menu, which used to close without showing what you chose. In menus that choose one of several, the current one has a check.
- On iPhone, the composer no longer grows by a row when you begin to write while the agent works: “Queue” takes its place next to the model, whose name is shortened if need be.
- A message sent while the agent works stands in the queue above the composer from the start, instead of appearing in the conversation first and moving there. Pressing Steer Now or × just as the agent takes the message no longer leaves an error.

## [0.1.23] - 2026-12-29

### Added

- An inbox: what waits for you from every session, topic and automation in one place. Requests and errors are under Needs Action, finished work under Unread, and you can put anything off for later. On the computer a row opens its session next to the list; on iPhone it is a tab of its own. Its icon has the number of what needs action, and ticking something off shows on all your devices. This needs the hub of this version; a hub whose configuration lists its `modules` also needs `inbox` there.
- An automation can keep its successful results to itself: "Put the result in the inbox" on its page, `cove task create --report off`. A failure always comes through.
- An agent in a Cove session is told as it starts that the `cove` skill is there for delegating work, messaging other sessions and scheduling automations.
- “Check for Updates” in the hub's version row asks for a new version right away. This needs the hub of this version.

### Changed

- New Topic asks first what leads it. "New Session" goes on to the new-session page: you choose the device, repository, agent and model where you always do, and the first message makes the topic; without a name it takes the first words of that message. "Existing Session" is a menu of the sessions that are there, and the title of the one you choose goes in as the name, there to be changed.
- A notification that work ended now comes for what you started, for a topic's main session and for automations. Sessions another session sent out end silently. Requests and errors always come.
- On the computer, automations are listed in the sidebar, each with its last runs, and the one you open is changed right there: “Save” and “Cancel” come up once something is different, and what you have not saved waits while you look at others. The edit window is gone, and “Run Now”, “Pause” and the rest stand next to the name.
- On the computer, a run of an automation opens its session next to the automations instead of leaving the page, with its own terminal and files. A button in its bar opens it on the sessions page.
- A message you send while Claude Code, Codex or Antigravity works goes into the agent's own queue, so Cove and the terminal show the same messages waiting, and “Steer Now” is the agent's own way of sending at once. What becomes of them when you stop a turn is up to the agent too: Claude Code sends them right away, Codex and Antigravity give them back and they return to the composer. While Antigravity works, a waiting message with a picture can't be withdrawn.
- `cove send` queues the same way. `--now` sends in one step, and says so when it had to queue; `--wait` follows your message to the turn that received it, and returns when that turn asks something or your message is withdrawn. For `--now` the other computer needs this version too.
- The hub looks for a new version when it starts and every six hours, no longer each time the devices page opens, which could use up GitHub's limit for the network and end in “Unable to check for updates”.

### Fixed

- A session you are looking at on iPhone or iPad no longer sends a notification to your other devices.
- On the computer, the number of sessions that wait for you stands in the middle of its disc on Topics.
- While you choose the main session of a new topic, the sessions no longer change places as they go on working.

## [0.1.22] - 2026-12-29

### Added

- Topics: a session together with every session it sent out, and those they sent out, on one page. The main session stays in the middle; on the computer any other session of the topic opens next to it with its own terminal and files, and a graph shows all topics at once. On iPhone topics are the first tab, on iPad the first half of the sidebar. Start a topic with a new session or make one of a session you already have. You can put another main session in place of the first, which then takes over what is running, or dissolve the topic. This needs the hub of this version; a hub whose configuration lists its `modules` also needs `topics` there.
- `cove topic ls` and `cove topic get` list topics and the sessions in them. Agents can read topics but not make or change them.

### Changed

- The session list stays short with many domains, devices and repositories. A repository lists the sessions you opened last and what is going on, with the rest behind "N more"; the list can be narrowed to one repository; sessions another one sent out are folded under it. A device's name stays in view while its rows scroll.
- A new terminal on a Mac or Linux computer opens your own shell with your settings, as iTerm or Terminal does, instead of `/bin/sh`. Automations that run a command keep `/bin/sh`.
- A session whose turn finished while you were elsewhere opens at the start of the final answer instead of its end. Once you have been there, it opens where you left it.

### Fixed

- On iPhone and iPad, a domain added by opening a pairing link connects right away instead of after the next start of the app.
- On iPhone and iPad, opening "Details" on an error no longer moves the conversation.

## [0.1.21] - 2026-12-28

### Added

- Automations can skip a time that comes while the last run is still going, next to queueing it or running several at once. `cove task create` and `edit` take `--when-full skip`.
- Automations can close the session they opened once the run succeeded. It waits for background work, and leaves the session open when you wrote in it. A failed run always keeps its session.
- Automations can go on in the same session: the first run opens it and later ones continue there, also after it was closed, so the whole history is in one place. This replaces picking one of the existing sessions; automations that already write to one keep doing so, and `cove task create --session` still makes them.
- Plugins can keep data of their own on the hub. It survives restarts and updates and is in every backup. Removing a plugin keeps it, unless you choose to delete it too.
- A plugin can bring a skill that tells agents when and how to use its tools. Sessions get it when Cove starts their agent.
- `cove plugin install` also installs from a private repository, with the git sign-in of the computer you run it on. Run it again to update.

## [0.1.20] - 2026-12-28

### Fixed

- Opening a session whose latest turns are very long no longer cuts the connection, again and again. The newest part opens first and older turns load as you scroll up. This needs the hub of this version.

## [0.1.19] - 2026-12-28

### Added

- iPhone and iPad: add a plugin repository, install, set up, update, turn off and remove plugins. Adding a folder, trying a tool and the log stay on the desktop.

### Changed

- Updating the hub no longer keeps it away while the database is changed: that happens before the restart, and the hub serves meanwhile. A backup is taken first only when stored data is changed or removed. This starts with the update after this version.
- The hub no longer stores what terminals drew on the screen, which could take up half of its database without being shown anywhere, and frees the space after the update. Conversations, live terminals and their scrollback stay as they are.
- A backup taken before an update is deleted after seven days, or after three more updates.
- iPhone: the domain filter is at the top left of Sessions and Manage, and the tab bar is in the middle.
- iPhone and iPad: Automations no longer shows examples while there are none.

### Fixed

- iPhone: the tab bar and the buttons at the top move with their page when you open a session or go back. The tab bar no longer appears late.
- Windows: a message with an image is marked as delivered. Before, it stayed unconfirmed and held back the messages after it.
- Windows: Cove's hooks for Codex run again. Every one of them used to fail.

## [0.1.18] - 2026-12-26

### Added

- Automations, on desktop, iPhone and iPad: have an agent work at a time you set. Each run opens a new session, runs a command in a terminal, or writes to a session you already have, daily, on weekdays, weekly, at an interval, once, or by a cron rule. While one run goes on the next one queues, or up to ten run at once. The page shows how the last runs went and lists every run, and you get a notification for each run that succeeds or fails. Pause one or all of them, run one now, or start from an example. The hub and the device need this version of Cove.
- `cove task` lists, adds, edits, pauses, runs and removes automations from the command line.
- Plugins connect a domain to other services: they receive events such as messages, and give agents tools. Install one from a public repository or a folder on your computer under Plugins on the desktop, sign in, and every agent in the domain can use its tools, as its own approval mode allows. iPhone and iPad show them too: what a plugin received, and signing in again when it has expired. A plugin runs on the hub and can read the hub's files and saved keys: install only what you trust.
- `cove plugin` starts a plugin library from a template, installs and updates plugins and calls their tools. The `cove-plugin-creator` skill in the repository teaches an agent to write one.
- Filter by domain: with more than one domain joined, one button narrows sessions, search, automations, plugins and devices to a single domain, on desktop, iPhone and iPad. Notifications, dots and counts still cover every domain, and only you change the filter.
- Give each domain a logo from its page in Devices. It is the same on all your devices; without one, the domain shows the first character of its name. The hub needs this version of Cove.

### Changed

- iPhone has a tab bar: Sessions, and Manage for automations, plugins, devices and settings. Search and New Session are at the top right.
- A domain name can be up to 8 Chinese characters or 16 letters. A longer name you already have stays until you rename it.

## [0.1.17] - 2026-12-25

### Added

- Folder paths in replies and documents open the folder, on desktop, iPhone and iPad. A folder outside the session's opens on its own, with Back to where you were.
- Full paths written as plain text, such as `/Users/you/Downloads/chart.png`, are links to the file or folder, like paths in inline code.

### Fixed

- In a long conversation, a rewind no longer cuts a device's sync off every minute, which held up all of its sessions: messages stayed unconfirmed and finished turns kept showing as running. Upgrade the hub and the device's node.
- Replies to a Claude Code scheduled reminder now appear in a turn of their own instead of under the message before it, and your next message no longer removes the reminder as if you had rewound.
- HTML files that use browser storage, cookies or page history while they start now open in the file preview instead of a blank page. What such a page stores is gone when you close it.

## [0.1.16] - 2026-12-23

### Added

- Install, update and sign in to agents from a device's Agents page on desktop, iPhone and iPad, one at a time, or install and update all of them at once. “Update” appears with the version numbers when a newer version is out. Setups go on when you close the app, and one that fails keeps its output. You sign in from the browser of the device you are using. The device needs this version of Cove.

### Fixed

- Claude Code progress notes (marked “summary” in its terminal) now show as soon as you open the steps they belong to, without a second tap.
- On desktop, thinking in a sub-agent’s panel now says how long it took, and thinking without text no longer opens to just the word “Thinking”.
- On Windows, the node now looks for the `.cmd` that npm installs, such as Codex’s, instead of the shell script next to it.

## [0.1.15] - 2026-12-22

### Changed

- Plain terminals appear alongside conversations on desktop, iPhone and iPad, including in search and the archive. Open them from the session list. While an agent runs in a shell, its row takes the shell’s place.
- Turn actions now appear in the order Copy, Fork, Rewind on desktop, iPhone and iPad. Fork stays in place when Rewind is unavailable.

### Fixed

- A Claude Code session that compacts context while idle returns to idle afterwards instead of showing as working until the next message.
- A pending macOS permission prompt or an unresponsive drive in the file browser no longer freezes the whole node. You can keep working in terminals while file requests wait.
- Mac releases of `cove` now use a stable signing identity so Files and Folders permissions can carry over between signed upgrades. macOS may ask once more when you first upgrade.

## [0.1.14] - 2026-12-20

### Fixed

- Resuming an archived session after its node restarted (for example after an upgrade) opens the session from hosted storage before starting the agent, instead of failing.
- On iPhone and iPad, the Copy reply, Rewind to Here and Fork from Here icons under a finished reply sit closer together.
- Agent notices in an iPhone or iPad conversation, such as "Compacted while idle" or a hook error, show in full and wrap onto more lines instead of being cut in the middle.

## [0.1.13] - 2026-12-20

### Added

- Install a signed Windows x64 node from Add Node on desktop or iPhone. Choose Windows, run the command in PowerShell and enter the join code. Update All now upgrades Windows nodes while agent sessions keep running.
- On a Windows device, Choose Environment and Import Project on desktop and iPhone list every drive under This PC.

### Fixed

- Rewinding a conversation on desktop, iPhone or iPad keeps earlier pages and the composer visible while the chat refreshes. “Rewind to Here” keeps the selected turn and any automatic turns before the next prompt. That prompt returns to the composer if the draft is empty.
- Claude Code waits for the rewind confirmation to finish drawing before checking the selected message.
- On iPhone and iPad a failed rewind or fork closes its preview so a retry uses a fresh confirmation.
- An open iPhone or iPad conversation recovers after an interrupted history refresh. If the hub refuses the refresh, Retry updates the conversation in place.
- A fork opens with the copied conversation through the chosen turn on both clients, up to 1000 turns at once.
- On iPhone and iPad, Fork appears only on supported turns in unarchived sessions. Your `/compact`, `/clear` and `/goal` commands appear as a single line without action buttons.
- Desktop shows the goal text once and labels a bare `/goal` as clearing the goal.
- The hub writes replayed conversation history in batches to reduce database round trips during a rewind.

## [0.1.12] - 2026-12-20

### Added

- A node runs natively on Windows x64, on herdr-core named pipes as a per-user logon task, with the
  same features as on macOS and Linux. There is no Windows release binary or installer yet: build
  `cove.exe` from source as the [deploy guide](deploy/README.md#windows-logon-task) describes.
- Desktop and iPhone use a Windows device's sessions like a Mac's: Windows paths in files, file links,
  `@` search, new worktrees and Import Project, and deleted files go to the Recycle Bin.

### Changed

- On iPhone and iPad, a finished turn ends with a row of icons right under the reply: Copy reply,
  Rewind to Here and Fork from Here. Sent messages no longer have a long-press menu or show their
  time; hold one to select its text.

### Fixed

- On iPhone, opening or closing steps or thinking no longer makes the conversation and the
  composer flicker or move the text above.
- On iPhone, a conversation no longer shows its top or middle for a moment as it opens.
- On iPhone, lines such as “Compacted the context” are no longer cut short, and use the app's language.
- HTML previews of files saved with a byte order mark no longer start with a stray character.

## [0.1.11] - 2026-12-20

### Added

- Skip some questions of a question card and answer the others, in Claude Code and Antigravity
  sessions. The agent gets the skipped questions unanswered, as when they are skipped at its terminal.

### Changed

- Desktop and iPhone now preview and edit text files up to 32 MiB, with progress as they load.
  Larger files open as read-only source.
- HTML previews can run scripts from the page, nearby files and CDNs. Pages can make network
  requests from your device while isolated from Cove.
- On iPhone and iPad, hold reply text to select it in place with the system controls.
  The custom Copy / Select Text menu and the Select Text sheet are gone. Tap Copy reply
  below a finished turn to copy the whole reply.
- The bridge is verified against agy 1.6.0. To-do updates are now recorded; sub-agents can no longer
  ask questions.
- The bridge is verified against Codex 0.179.0. Goals are disabled in new chats, and the current-model
  reasoning picker applies the chosen level to the session with Enter.
- The bridge is verified against Claude Code 2.1.353. Its first-run folder prompt now reads "Trust this
  folder?" and is recognized as before; new bookkeeping record lines and fields are ignored.

### Fixed

- On iPhone, the conversation no longer goes blank when it opens or when the keyboard appears.
- × on an Antigravity question card with several questions now dismisses all of them; before, it
  skipped only the first and the card stayed.
- A Claude Code question card with several questions can be answered from the app after the agent
  stopped waiting for a remote answer; the summary before submitting was not recognized.
- A question skipped at the Antigravity terminal is no longer shown as the answer "User Skipped".
- On the Mac, with the sidebar collapsed, the icon rail takes the main area's background, so the
  traffic lights sit on one surface instead of across the rail's edge.
- Pointing at the sidebar's or the right panel's edge darkens that edge's line instead of drawing a
  second line beside it.

## [0.1.10] - 2026-12-19

### Added

- On iPhone and iPad, a finished turn ends with a Copy Reply button that copies the whole reply.
  Hold a reply for Copy, or Select Text to select across its paragraphs.

### Changed

- While a turn runs on a narrow window or a phone, its process line keeps the running step and
  its timer whole and shortens the step counts instead. Opened, the line shows the counts of
  every step, and the running step is in the list.

### Fixed

- On iPhone, a short conversation no longer opens shifted to the left with its top under the
  title bar.
- A relative file path in a reply that starts below the session's folder now finds the file
  when exactly one file in the repository ends with that path.
- On iPhone and iPad, reopening a long conversation goes back to where you were reading instead
  of jumping to its end, and the conversation no longer shows a blank screen or sits to the left
  after its turns change height.
- Answering an agent's question from the app works again after the question has waited a while,
  and × on a question card declines it, as Esc does at the terminal.

## [0.1.9] - 2026-12-18

### Changed

- A file name written alone in a reply, such as `README.md`, is no longer a link. Paths with a
  folder, such as `src/retry.ts:12`, and paths starting with `/` or `~/` still open the file.

### Fixed

- Opening a file that isn't there now says it doesn't exist, and opening a protected location
  says so, instead of one message for every failure.

## [0.1.8] - 2026-12-18

### Added

- On Mac, the file panel and attachments can be enlarged to fill the whole window, and restored
  to where they were.

### Changed

- On iPhone and iPad, tapping anywhere on a repository or worktree row folds and unfolds it.
  Swipe the row left and tap More for its sheet: New Session Here, its terminals, Pin and Remove
  Project. Hold a row for about half a second to reorder it.
- On Mac, resting the pointer anywhere on a repository or worktree row shows where it is. Their
  menus no longer repeat that or offer New Session Here; use the row's New Session button.
- Worktree rows fold like repository rows, on Mac and iPhone.
- While a turn runs, its process line shows what happens now, the running step or Thinking
  between two steps, and its counts grow in place. Nothing flashes in and out below it any more,
  a single call is a line too, and the line no longer runs past the text column.

### Fixed

- On iPhone and iPad, the session list scrolls again when a swipe starts on a row.
- On iPhone, opening a conversation no longer sometimes shows an empty screen until you scroll.
- On Mac, the file panel can be dragged wider or narrower again at ordinary window widths.

## [0.1.7] - 2026-12-18

### Added

- On Mac and iPhone, the file page previews Markdown, CSV and TSV tables, JSON, pictures, PDFs,
  Mermaid diagrams and static HTML, each with its source. On Mac you can open a file with Quick
  Look or in this Mac's apps. On iPhone you can open it in another app or share it.
- File paths in messages and tool rows are links that open the file page. Attachments sit after
  the message body.

### Changed

- The session list on Mac and iPhone shows every joined domain at once, grouped by domain,
  device, repository and worktree, with an optional Pinned section on top. The domain switcher is
  gone, and search covers every domain.
- Plain terminals no longer appear in the session list. Reopen one from its repository or worktree.
- Domains no longer have a user name or avatar, and Settings no longer has an Account page.
- Tool calls and thinking between two progress updates fold into one line that counts them, such
  as "Read 5 files, ran 2 commands, thought 3 times". While a step runs, the line shows it first.
  If a step fails, its reason shows there until the next step starts. Open the line to see each
  step in order.

### Fixed

- On iPhone, long turns no longer freeze the app or get it closed by the system.

## [0.1.6] - 2026-12-17

### Added

- On Mac and iPhone, a running task's checklist stays above the composer until the steps finish.
  Cove shows steps when Antigravity, Claude Code or Codex reports them.
- You can answer a Codex question while it keeps working, save it for later or dismiss it.
  Replies keep their own drafts and show delivery status across devices.

### Changed

- The conversation shows progress updates, tool calls and follow-up messages in the order they
  happen. When the turn ends, its work folds in place and the final answer stays visible.
- A failed tool call gets a small red dot on its icon. Expand the row to see the output and exit
  code. Only a failed turn or a message that could not be delivered triggers a failure notification.

### Fixed

- On Mac, closing a session keeps the conversation and sidebar selection in place until the hub
  confirms the session has closed. Switching to another session while waiting keeps it open.
- Cove recognizes lowercase Codex service tiers and keeps rejected shell commands out of the
  background task list. On Mac, Stop All shows the reason when it fails.

## [0.1.5] - 2026-12-17

### Fixed

- Nodes release terminal connections on shutdown so an upgrade can restart the node while keeping
  agent sessions alive. Reconnected sessions restore paste mode so Enter submits the message.
- Cove waits for the full Codex prompt before pasting the first message so Codex can attach images
  sent during startup.
- When an agent starts or resumes, Cove keeps the first terminal output and waits for a busy agent
  to become idle before sending queued messages.
- On iPhone and iPad, failed and unconfirmed messages stay where you sent them. New replies and
  the progress indicator appear below them.

## [0.1.4] - 2026-12-17

### Added

- On Apple silicon Macs, Settings → About can install a verified update from the hub. If you use 0.1.3 or
  earlier, install the 0.1.4 DMG once and upgrade the hub to enable future in-app updates.
- On iPhone and iPad, Settings → About opens TestFlight for updates, or its App Store page if needed.
  Both clients flag available updates and offer Update App when pairing requires a newer version.
- Set a session title with `cove create --title` or change it later with `cove rename`.

### Changed

- Agents in sessions can run the same Cove CLI commands as the device owner, including hub upgrades and
  release token management on the hub host.
- The bridge is verified against agy 1.5.32.
- Running indicators on the desktop share one clock. Both clients keep them out of the conversation.

### Fixed

- Failed turns show their error once, in place, including after a retry. Desktop also shows errors from
  slash commands. Claude Code API failures now put the session in the error state.
- Claude Code questions can still be answered from the app when the hook expires and the question
  remains on screen. A late input confirmation now unblocks the send queue.
- Stopped Claude Code tasks leave the running list. Finished agy commands leave it and show their exit
  code even when agy truncates long output.
- Busy sessions keep their connection during one-way traffic. Reattached sessions keep their agent
  version across decoder upgrades, and the node removes finished session terminals from herdr-core.
- First-time node installs can wait for a cold download and retry failed connections. Hub address discovery
  skips container and virtual machine interfaces. Worktree creation handles paths through symbolic links.
- Widening the desktop sidebar keeps the conversation visible beside the file panel. Long iPhone titles
  fit the navigation bar and leave with the page when you swipe back.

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

[Unreleased]: https://github.com/powtick/cove/compare/v0.1.30...HEAD
[0.1.30]: https://github.com/powtick/cove/compare/v0.1.29...v0.1.30
[0.1.29]: https://github.com/powtick/cove/compare/v0.1.28...v0.1.29
[0.1.28]: https://github.com/powtick/cove/compare/v0.1.26...v0.1.28
[0.1.26]: https://github.com/powtick/cove/compare/v0.1.25...v0.1.26
[0.1.25]: https://github.com/powtick/cove/compare/v0.1.24...v0.1.25
[0.1.24]: https://github.com/powtick/cove/compare/v0.1.23...v0.1.24
[0.1.23]: https://github.com/powtick/cove/compare/v0.1.22...v0.1.23
[0.1.22]: https://github.com/powtick/cove/compare/v0.1.21...v0.1.22
[0.1.21]: https://github.com/powtick/cove/compare/v0.1.20...v0.1.21
[0.1.20]: https://github.com/powtick/cove/compare/v0.1.19...v0.1.20
[0.1.19]: https://github.com/powtick/cove/compare/v0.1.18...v0.1.19
[0.1.18]: https://github.com/powtick/cove/compare/v0.1.17...v0.1.18
[0.1.17]: https://github.com/powtick/cove/compare/v0.1.16...v0.1.17
[0.1.16]: https://github.com/powtick/cove/compare/v0.1.15...v0.1.16
[0.1.15]: https://github.com/powtick/cove/compare/v0.1.14...v0.1.15
[0.1.14]: https://github.com/powtick/cove/compare/v0.1.13...v0.1.14
[0.1.13]: https://github.com/powtick/cove/compare/v0.1.12...v0.1.13
[0.1.12]: https://github.com/powtick/cove/compare/v0.1.11...v0.1.12
[0.1.11]: https://github.com/powtick/cove/compare/v0.1.10...v0.1.11
[0.1.10]: https://github.com/powtick/cove/compare/v0.1.9...v0.1.10
[0.1.9]: https://github.com/powtick/cove/compare/v0.1.8...v0.1.9
[0.1.8]: https://github.com/powtick/cove/compare/v0.1.7...v0.1.8
[0.1.7]: https://github.com/powtick/cove/compare/v0.1.6...v0.1.7
[0.1.6]: https://github.com/powtick/cove/compare/v0.1.5...v0.1.6
[0.1.5]: https://github.com/powtick/cove/compare/v0.1.4...v0.1.5
[0.1.4]: https://github.com/powtick/cove/compare/v0.1.3...v0.1.4
[0.1.3]: https://github.com/powtick/cove/compare/v0.1.2...v0.1.3
[0.1.2]: https://github.com/powtick/cove/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/powtick/cove/releases/tag/v0.1.1
