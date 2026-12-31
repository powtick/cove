# Topics

A topic is one thing the user is working on: a **main session** they talk to, and every session it sent out. Topics are where the user stays; the session list ([components.md §1](components.md#1-session-list-device--repository--worktree--session)) is where a session is looked up. A session's page is the same one in both ([components.md §5](components.md#5-title-bar)–[§10](components.md#10-terminal-surface-desktop)). How the hub keeps topics is in [docs/architecture/topics.md](../docs/architecture/topics.md); §1 holds for both clients, §2–§7 are the desktop, §8 is iPhone and iPad. Colors, type, sizes only reference names in [foundations.md](foundations.md) and `design/tokens`.

The rules both clients share (the dispatch tree, what a topic's row shows, what it takes along) are in `design/fixtures/topics.js`, checked by `design/usecases/topics.json`.

## 1. What is in a topic

- **One main session**, open or closed. The others came in by themselves: what a session of the topic sent out, and so on down, and what was forked from one. No session is moved in or out on its own; an automation's sessions are in no topic.
- **One main repository** per topic, on the main session’s device. Cove prepares it for the topic. A separate, optional list of imported projects tells participants where work is happening. It does not constrain where they can work.
- **Topic homes** stay out of repository filters, project menus and automation directory pickers. Sessions there show the topic’s current name wherever a repository name appears. If the topic has left the list, use the last name supplied by the hub in `home_name`. Dissolving a topic leaves its directory and any open sessions in place. Omit the branch. The title bar’s second line has just the device.
- **The user manages the topic.** Agents can look up topics (`cove topic ls`, `cove topic get`) and edit their repository lists.
- **The mark of a topic** (at the end of its row): while sessions in it wait for the user, their number on an amber disc; else its most urgent state, as one mark ([components.md §1](components.md#1-session-list-device--repository--worktree--session) “Folded rows”). Waiting, errors and running count every session in it. The green dot counts only the main session: each one it sent out ends with something new to read. Plain terminals never count.
- **Ended**: a topic none of whose sessions is open. It folds away under “Ended N” and comes back when one of them is resumed.
- The page is there while some joined domain's hub has the `topics` module on ([modules.md](modules.md) “Hub features can be switched on and off”). Without it the app opens on the sessions, as before.

## 2. The sidebar

Top to bottom, in the module's sidebar ([modules.md §1](modules.md#1-navigation)):

- “Topics”, then the rows **New Topic** and **Graph** (not there while there is no topic, nor in a single column).
- **The topics** of the shown domains, in the order they were made, `row` high: the domain's round logo while several domains are shown (a topic glyph otherwise), the name, the mark. The ended ones after them under “Ended N”, folded.
- A line that can be dragged up and down (↑ ↓ with the focus on it, double-click for the default). The list of topics takes at most 45% of the height until then; both parts scroll on their own.
- **The dispatch tree** of the topic on screen: who sent out whom, thin `hair` lines down the side, each level indented a step. In the order the sessions were opened, never by state. The main session comes first; what nobody in the topic sent out (a fork, a former main session) stands on the outermost level after it.
  - The main row reads “Main conversation” (「主对话」) unless the session has a nonempty user title (`title_source: user`). Use that title verbatim. The open main session keeps its `text` title and full-colour agent mark even when idle. Its status mark follows the session as usual.
  - Every open row has two lines: the agent mark and the title with the status mark, and under it where the session works, “device · repository · branch” (`caption`, `text3`, rising to `text2` on hover or selection). Keep the place even when it matches the row above. This is the one second line in a list: these sessions are often on other devices and branches, and nothing above them says so. Short of room the device and the repository give way first, then the branch is cut in the middle.
  - What a session sent out folds under it: the number at the end of its title folds and opens it (there while folded, with the dot of one that needs you or failed, otherwise on hover), and so do ← and → on its row. The main session's do not fold. Everything starts open; opening a session from anywhere unfolds its way there.
  - A closed session stays in the tree, faded and with one line, while something under it is open. The other closed ones are at the end under “Closed N”, folded, the last closed first.
  - Pressing the main session leaves it alone in the middle. Pressing any other opens it in the drawer (§3). Only the session in the drawer gets the rounded `sel` background and current marker. With the main session alone no tree row is current.
- A topic's menu (right-click, or “…” on hover): Rename, Repositories, Replace Main Session, Dissolve Topic. A session's menu is the one its title has. ↑ ↓ go through all rows; renaming works in place as for a session.

## 3. The main session and the drawer

- **The middle is always the main session.** Nothing takes its place, and no menu offers to.
- **Any other session of the topic opens in a drawer at the right**, with all a session's page has: composer, cards, terminal, files, plan, background work. Its bar ends with ×. The drawer is remembered per topic: leaving and coming back finds it as it was. Esc closes it when nothing in front of it takes the key first; Back returns to what was there before.
- **Widths.** The drawer is half of the room until dragged, by its left edge; both keep at least `content-drag-min` (400), and beside the graph the graph keeps `graph-min`. When the window is too narrow for the docked sidebar and both sessions, the sidebar folds away while the drawer is open and comes back when it closes; ⊟ then calls it over the page. When even both sessions do not fit, the drawer covers the main one.
- **Never a third column.** With the drawer open, a file panel, a plan or Agent details opens inside its own session's pane and covers it, with ‹ at its top left to go back; “Enlarge Preview” still takes the whole window.
- **The focus decides.** Session-level shortcuts ([flows.md](flows.md) Key handling) act on the pane the focus is in; opening the drawer puts it there, closing it gives it back to the main session. Answers, drafts and sends belong to their own session, wherever the focus is.
- **The main session closed**: its history stays in the middle, and the bar at the bottom has “Replace Main Session” and “Resume Session”.

## 4. Making a topic

**“New Topic” asks first for the name and what leads it**, in a dialog (`dialog-browse` wide): the name, and under “Main session” two rows to choose from, a check before the one taken: “New Session”, which it is to begin with, and “Existing Session”, faded while no conversation could lead one. The button at the end is never off: “Next” goes on with a new session, “Create Topic” makes the topic of one that is there. Return in the name does the same.

**Repositories** follows “Main session” for both choices. A row shows the project name, device and path, with × to remove it from the list. There may be none. A long list scrolls inside the dialog, keeping the actions reachable.

- **Add Repository** lists imported projects by device. Each press toggles a check and keeps the menu open. A project is identified by device and workspace together. Once a project or an existing session is chosen the list belongs to that domain. At its `topic_repos_max`, unchecked projects and imports are disabled. Checked projects can still be removed.
- **Import Project…** ends each device’s group and opens its folder browser. It is unavailable on an offline device. Going offline closes the browser. If the chosen folder is a main repository, the browser says it cannot be imported as a project and stays open. Importing registers the project immediately and selects it. Canceling the dialog leaves that project registered.
- The presence of `hello.constants.topic_repos_max` enables repositories for the domain, even before its first topic. Without it, the form and menu omit Repositories and both launch pages keep the directory picker, even if cached topics include repository data.

**With “New Session”** it goes on to the new session page ([components §11](components.md#11-new-session)) in the middle, “New Topic” the current row: the question names the topic, the target bar holds just the device, and the cursor is in the prompt. The main session starts in the main repository, even on a device with no projects. The first message starts the main session and makes the topic, in one step, and the page turns to it. A session that couldn't be started makes no topic; the reason is on the page, which stays as it was filled in.

- **The name** is the page's title, only to be read: it was asked for already. Left empty in the dialog the topic takes the first words of the message, by the rule for an automation's name ([modules.md §2](modules.md#2-automations)), shown there as they are written; before that the title is “New Topic”.
- It starts on the device of the session on screen or the last one looked at. With projects picked the devices are those of their domain. Changing the domain filter leaves the chosen projects, their domain and the draft in place. Otherwise the menu has those of every shown domain with topics, under each domain's name while there are several; one of another domain takes the text there, not the files. A terminal can't be picked.
- Its draft is its own, apart from the new session page's: left with something written, it is there again with its device. Reopening New Topic recalls the name and projects only when a first message was left in the draft of a shown domain.

**“Existing Session”** opens a menu of the open conversations in no topic: the last active first as the dialog opened, and no row moves after that. A row says where the session works, or how many sessions come along with it (“With 3 it sent out”). Picking one puts its title in as the name, there to be changed; picking another puts that one's in its place, but a name that was written or changed stays. The row shows the one picked; with the name emptied the topic takes the session's title. The page turns to it with the focus in the composer. Back on “New Session” a title that was put in goes again.

- **From a session's menu** (“Make a Topic”, while it is in no topic) the same dialog, with that session in place of the two rows and its title filled in already. The name and repository list can be changed.
- The session keeps its working directory. The main repository is prepared separately and may become available later. What a session sent out earlier comes along, closed ones too, except what is in another topic already.

**No topics yet**: “No topics yet”, one “New Topic” button, and up to five open conversations that sent work out, with how many each sent. Pressing one opens the dialog on it.

## 5. Changing a topic

- **Repositories** opens the same list. The fixed first row shows “Main Repository” and its device. It opens the [file panel](files.md#1-right-panel-desktop) under the topic’s name even if the session works elsewhere or has closed. A pending home says “Not created yet”. Pending and offline homes cannot open.
  - The other rows have a single-line note, “What it is for”. The hub’s `topic_repo_note_max_chars` limits its length in UTF-16 code units after trimming whitespace. Offline projects show the device status. A removed project keeps its last name, device, path and note with “Removed”. Its × still works.
  - Done or opening the main repository saves a changed list. On a version conflict, replay the local additions, removals and note edits on the returned list. If saving fails the dialog stays open with the edits. Esc dismisses it. A pending save belongs to that opening of the dialog, even if the same topic is reopened.
- **Replace Main Session** opens the new session page in the middle with the main session’s device and agent selected. Its editable first message reads “Take over from the session “…” (id). First see how far it and the sessions it sent out have come.” It can be changed or deleted. Cove adds nothing else. Once sent, the new session is the main one, and the old one is closed and stays in the tree. If it couldn't be started nothing changes. × goes back.
  - Choosing another device copies the main repository there. Show “Copying the main repository” alone until the first bytes arrive. Then give a percentage for a positive total, otherwise the bytes copied. Explain known failures in the user’s language. If the cause is unknown, say the main repository could not be prepared. If the source is offline, show why sending is unavailable. A failed move keeps the topic as it was and the draft on the page, with the reason. If the hub refuses a message to the previous main session during the move, restore its text and files ahead of the current draft and show the send failure. The user can send again. When a device needs an update, the message names it.
  - Replaced on another device at the same time: “The main session was replaced on another device”; when the new session had started by then, it stays in the topic as an ordinary one and the sentence says so.
- **Dissolve Topic** asks first ([states.md §6](states.md#6-confirmation)): “Dissolve Only” leaves every session as it is, in the session list; “Dissolve and Close Sessions” closes the open ones too. When some are on a device out of reach the dialog says how many, and that they close once it is back. With every session closed already there is one button.
- Errors appear in the dialog or on the page where the action was taken.

## 6. Graph

Every topic that goes on, as dots and lines: each session with a line to the one that sent it out, each topic a small tree around its main session, the trees close together. Sessions in no topic are not in it. Desktop only.

- **A dot** is the agent's mark with the title under it (over it where its lines go down). The main session stands on a light grey disc and has its topic's name. The status sits at the disc's lower right; running is a turning ring around it; an idle or unreachable session is faded. A closed one is a small grey dot without a name.
- **Pressing** the main session goes to its topic; any other opens in the drawer beside the graph, whose bar then has a button to its topic. Resting on a dot shows the title, where it works and its state, and lights the line of sessions it belongs to, the rest dimmed; so does the keyboard focus.
- **At the top** the states that occur, each with its number: pressing one leaves only those bright, pressing it again brings the rest back. “Closed N” brings the closed ones in.
- **Moving**: dragging the ground moves the whole; two fingers scroll, pinch or ⌘ with the wheel zooms; at the lower right zoom out, zoom in, show all. A dot can be dragged; what hangs on it follows and it stays there until the page is left. Names never get smaller than `caption` on screen: far out only the main sessions keep theirs.
- The layout is worked out from the tree alone, so the same topics always lie the same way, and news in a session moves nothing.

## 7. Getting there

| From | To |
|---|---|
| Starting the app | Topics, on the topic it was left on, else the first that goes on |
| A notification of a main session | Its topic |
| A notification of another session in a topic | Its topic, the drawer on that session |
| A notification of a session in no topic | The sessions page |
| The session list, search, a mail's sender | The sessions page, that session alone |
| The inbox, an automation's run, a plugin's event | It stays on that page, in a drawer like this one ([inbox.md §4](inbox.md#4-desktop), [modules.md §2](modules.md#2-automations), [§6](modules.md#6-plugins)) |

On iPhone and iPad see §8.

## 8. iPhone and iPad

The same topics and the same actions, laid out for one session at a time: no drawer, no graph, no line to drag. One step from the list to the main session, one more to any other.

- **The first tab** is “Topics”, and the app opens there ([modules.md §1](modules.md#1-navigation)). Under the large title a card for each topic, in the order they were made: its name (headline; the domain's round logo before it while several domains are shown) with the mark at its end; the agents of its open conversations side by side, the main session's first and on a `fill2` disc (8 at most, then “+N”); and, when a session that is not the main one waits or failed, that session's title. The ended ones are under “Ended N”, folded. “+” at the top right makes one.
- **Tapping a card goes right to the main session.** Holding it brings the topic's menu (§2). A card has no reordering, so nothing else wants the long press.
- **The tree is a page of its own**, behind one round button at the top right of every session in a topic, left of “Files” (SF Symbol `list.bullet.indent`), with an amber or red dot while another session of the topic waits or failed. It looks like the page of cards it is reached from, a system `List`, inset grouped: §2's tree is one card, with its lines, and the closed ones are under “Closed N” as the topics that ended are, a card of their own once it is unfolded. A row has the agent's mark (the main session's on a `fill2` disc, as on its card), the title (body) with the place under it (footnote; short of room the device goes first, then the middle is cut), and at its end the number that folds what it sent out and the state. Follow §2 for the title, the idle main session’s colours, the `hair` lines and each open row’s place. When opened from the main session no row is selected. From another session only that row is selected, with a rounded `sel` background inset by `tight` on all sides. Its place uses `text2` over the selection. At accessibility sizes, an open row keeps the mark, count and state together at the top. The title and full place wrap below, clear of the line from the mark. The whole row remains tappable. Tapping a row opens the session, swiping an open one left reveals “Close Session”; the topic's menu is “…” at the top right.
- **One step back is the main session.** Any other session of a topic lies over the main one, whichever way it was opened: from the tree, or from a notification. From the session list, a search, a mail or an automation's run it is alone, and back leads where it was opened.
- **Making one** (§4) starts with “+”. The sheet opens at full height when the hub advertises a repository limit. The limit also enables choosing repositories for the very first topic. It has the topic's name on top, “Main session” under it with the same two rows, “Next” or “Create” at the top right and as the keyboard's Return. With no conversation outside a topic it comes up too, for the name, with “Existing Session” faded.
  - **Repositories** follows the main session, also when the sheet was opened from a session. Each choice has its name and, below, device and path. Swipe left to remove one. The list can be empty. “Add Repository” opens a page of projects grouped by device. For a new session the domain can be chosen here when several offer repositories. Tap to check or uncheck any number, then go back. “Import Project…” under each device opens its folder browser ([components §11](components.md#11-new-session)) and checks the imported project. Offline devices allow no imports. An import stands even if the sheet is cancelled.
  - “Next” dismisses the sheet and opens the new session page (on iPad it takes the main area). The topic's name is the navigation bar's subtitle, under the agent. “Choose Environment” has the domain on top while several have topics. Each domain keeps its own repository choices. For a main session in the topic home only the device is chosen here. The agent menu stays in the title.
  - Under it “Existing Session”, a row that opens the system menu with the conversations to choose from, as the desktop's: its mark and title, where it works or how many come along under it, a check on the one picked, whose title the row then shows. A refusal is said right under the name.
  - From a conversation the same sheet is “Make a Topic” in the title's menu, on that session alone, the focus in the name.
- **Repositories** follows Rename in the topic menu, on a long press or in the tree. It opens a grouped list, with “+” for the same picker. The first row, “Main Repository”, shows the device and opens the topic’s files under its current name. It cannot be removed. It opens only when the hub reports the current home ready and the device is online. A copy on a previous device does not make the home available. The other rows show device and note, or “Removed” for a project no longer registered. Tap to edit the note, swipe left to remove just this row. Save checks the trimmed note against the hub’s limit in UTF-16 code units. Each change saves the list. A stale version reapplies only that edit to the current list.
- The home stays out of project lists, filters and pickers, including automations. In Sessions it appears after the device’s projects only for sessions with no other row. Search groups every match by where it works, including topic homes, with no separate Topics group. A session working there shows the topic name in place of the repository, without a branch. Use the live topic name first, then the last name kept with the session or workspace after dissolution. Its title menu stays the same.
- **Replace Main Session** (§5) is the new session page, pushed, its message written already. It is also at the bottom of a closed main session, beside “Resume Session”. For a topic with a home, choose a device and agent. Moving to another device requires the device with the home to be reachable. Show only “Copying the main repository” until the first bytes arrive, then the copied byte count alone if the total is unknown, or a progress bar and both counts when it is known. A failed launch leaves the message and reason on the page. File and copy error codes appear only in Details. Rename and Dissolve are system alerts, and so is an error of any of these.
- **iPad with its sidebar**: a segmented control at the sidebar's top, “Topics”, “Sessions” and “Inbox” (each only while some hub has it; none while there is only one), instead of the first three tabs; a notification turns it to the side its session is on. The card of the topic on screen is filled `sel`, “New Topic” floats at the bottom right as “New Session” does. A session opens in the main area, in place of the one before, and the tree comes down from its button as a popover, at least `topic-tree` wide.

### From an inbox card

The session name opens a temporary view within the card's drawer or sheet. Back restores the card. The conversation button beside the name or in the detail header opens the owning topic at that session when it belongs to a topic. Close the sheet first on iPhone. Archived sessions remain reachable. Deleted sessions leave only their name.
