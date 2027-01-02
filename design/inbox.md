# Inbox

The inbox holds what waits for the user, one row for each matter: a request, something that failed, work that ended. It is where they see across every session, topic and automation what is theirs to do, and it empties as they do it. What gets in, and when, is the hub's rule ([docs/architecture/inbox.md](../docs/architecture/inbox.md)); this page is what the two clients show. §1–§3 hold for both, §4 is the desktop, §5 iPhone and iPad. Colors, type, sizes only reference names in [foundations.md](foundations.md) and `design/tokens`.

The rules both clients share (tabs, groups, counts, a row that can be taken back) are in `design/fixtures/inbox.js`, checked by `design/usecases/inbox.json`.

## 1. Tabs and groups

- **Needs Action**: opted-in plugin events, plugin requests, permissions, plans, questions, forms and screen confirmations that wait, a question an agent asked while it went on, and errors, a failed automation's among them. A row goes when it is dealt with, wherever that was. Errors and questions asked in passing can also be ticked off; one an agent stands still for cannot.
- **Unread**: a turn the user started that ended, a topic's main session that ended, an automation's run (unless “Put the result in the inbox” is off for it, [modules.md §2](modules.md#2-automations)). What they watched end is not in it. One row for each session: a newer end takes the place of the one before. It goes once that session has been looked at, on any device and from any page, with ✓, or by writing in it.
- **Later**: what the user put there, from either tab. “Move Back” returns it; something new on the same matter brings it back by itself.
- **Groups** in a fixed order: Sessions, Topics, Automations; the newest first in each. A session in a topic is under its topic, each topic one line with its name and how many it has, folded to begin with, the number red while something in it failed. A session an automation opened is under Automations. A group with nothing is not there.
- **One type alone**: a menu beside the tabs, “All Types”, then each type with how many this tab has of it. The tabs then count that type only.
- **The domain filter** ([modules.md §1](modules.md#1-navigation)) narrows the page like any other. When something waits in a domain it hides, “N more in other domains” stands at the end of Needs Action; pressing it shows every domain again.
- **Nothing there** is one sentence: “Nothing needs action”, “Nothing unread”, “Nothing put off”.

## 2. The number on the icon

How many rows Needs Action has in every domain, whatever the filter or the type shows. With none of those but something unread it is only marked: a green dot on the desktop, the full tray in place of the empty one on iPhone, whose system badge has one look. Unread is never counted.

The icons of Topics and Sessions carry no mark of their own for domains whose hub has the inbox: the inbox is the one place that says it. For a domain without it (an older hub, or the module off) they go on as before. Marks inside the pages, on rows, topics and what is folded, stay.

## 3. A row

The large image identifies the subject. Sessions use the agent mark alone, approvals the plugin logo with the requesting agent when there is a session, and automations the unfilled lightning symbol on a plugin tile with the running agent. Use the plugin module symbol after removal. Read both names for accessibility. Fade the whole group when seen.

- **What it says** comes first, at most two lines, in the words it came in: the question; “Approval requested:” and the command or file; the plan's or form's title; the start of the reply; what went wrong, in red. Nothing is summed up. Unlike a notification it names the command: it is read inside the app.
- **Whose it is** under it, one line: the session's title, or the automation's name. This second line is needed: the first says nothing about where. Sessions started by an automation use the automation image and agent badge, including when the task is known only from the session.
- **When**, at the end: the time alone for today, else as an automation's times.
- **Opening one** takes what ended out of Unread, without “Undo”; the session stays open when its row goes. What waits, failed or was put off is only marked as looked at: its text goes to `text2` and the agent mark fades, as a seen session's does, and it stays until it is dealt with or ticked off. The session opens at the card, or at its end; a run that never got a session opens its automation.
- **Questions that can wait** open in the session’s bottom area. Only a matching open entry in the synchronized inbox brings its question up automatically. Match the domain, session and message id on a non-blocking question. An absent entry stays quiet, even on first load. A late entry brings its question up once. ✓ or Later on any device hides the card. Move Back brings it back. Opening the row, including in Later, or choosing Answer on the message brings up that question once without moving the entry. Keep selections and typed answers.
- **Plugin requests** open a full card in the desktop drawer or the iPhone or iPad sheet. The fixed header, on desktop the drawer's own title bar, identifies the plugin and account in one line, including when only one account is installed. Event headers and inbox subtitles use the account frozen on the event or request. In the inbox, show the plugin and account before the session or event details, even with a single account. The heading and blocks scroll together above a fixed source and action area. What was picked and written stays with its request, however the card was left, until the request is over. Choosing a session opens it over the card with Back, which finds the card as it was, scrolled where it was. The desktop list keeps only the originating request highlighted until the person opens another row or closes the card. The adjacent conversation button goes to the session or its topic. With no session show the device. A request that is dealt with keeps that line. A missing session name stays plain. Without a plugin preview, the app labels the action with its localized “Approve”. The desktop revision field starts at button height and grows with the draft. The buttons stay aligned with its bottom edge. Text in it, more than spaces, replaces Deny and the action verb with Return for changes. A choice reads like a question's option: its name, “Recommended”, then its note, here on as many lines as they take, its mark in line with the title. In a list the note keeps its words whole and the text makes room. An unknown block leaves only denial or revision. The action area has its full height from the start, so nothing moves when the card has been read; a card that cannot be read says why in place of its blocks and is read again once its hub is back. During submission, and after a timeout or lost response, the buttons, the choices and the revision field are all locked. What went wrong stands above the buttons in the form of every error ([states.md §1](states.md#1-errors)), with its details; an uncertain result says so and where to look. A receipt opens read-only.
- **Files on a request** appear in a list with the original name and size. Selecting the name opens the session attachment viewer on the same domain. Its usual fallback shows the name and size for an unsupported type. Back returns to the same scroll position, selections and revision text. A name without an attached file stays plain text.
- **✓ and Later** act at once, on every device. For five seconds the row stays where it was, faded, with “Undo” at its end; it counts nowhere any more. Undo brings it back as it was. After that it is gone without a trace on the page. Answers and replies are sent as anywhere and cannot be undone.
- If the entry changed while the finger was on its way (asked again, a newer end), nothing is ticked off: the row shows what is new.
- An error of ✓ or Later is one line at the top of the page. While a domain's hub is out of reach its rows stay as they were last known, and ✓ and Later are off.

## 4. Desktop

- **A module without a sidebar**, third on the icon rail, ⌘3 ([modules.md §1](modules.md#1-navigation)). One column at most `content` wide on `canvas`. Under the window's empty bar stands the page's name (`h1`), the type menu and the tabs at the end of its line, which stays while the list scrolls. In a page of 480 or less the tabs go under the name. With nothing there the one sentence is in the middle of the free page.
- A group is a card, a row in it at least two lines high; a topic's rows step in under its name.
- **Under the pointer, or with the keyboard on it** (not after a press), Later and ✓ take the place of the time. Return opens the row, ↑ ↓ go through the rows and the topics' lines; Undo gets the focus the pressed button had.
- **A row opens its session in the drawer at the right**, the same as beside a topic ([topics.md §3](topics.md#3-the-main-session-and-the-drawer)): all a session's page has, half the room until dragged, both sides at least `content-drag-min`; where that does not fit the drawer covers the list. The list stays, so the next row is one press away. The row whose session is open is filled `sel`.
- In the question card, × ticks off the entry. Both Later controls move it to Later. Escape in the write-in field folds the card locally.
- The drawer stays open when its row goes, and is there again when the module is come back to. Esc, × and Back close it; over a plugin request's card Esc and Back lead to the card and × closes both. The keyboard goes along: a card that opens takes the focus at its start, never on one of its buttons, its session takes it from there and gives it back, and with the drawer gone it is on the request's row, or on the row that took its place. A session named in it opens in its place; before its × one button leads to the session's topic, or for a session in none to the sessions page (“Open in Sessions”).

## 5. iPhone and iPad

- **The third tab**, between “Sessions” and “Manage”, with the system's badge. Large title “Inbox”, the domain filter at the top left as on every tab. Under the title the type menu, a pill as the session list's repositories, then a system segmented control with the three tabs and their counts. In a sidebar too narrow for the counts the tabs go without them.
- A system `List`, inset grouped, a section for each group. A topic's line unfolds its rows in place.
- **Tapping a row pushes its session**, over the topic's main one when it is in a topic ([topics.md §8](topics.md#8-iphone-and-ipad)); one step back from a session in no topic is the inbox. A question that can wait opens above the composer, including when tapped in Later.
- **Swiping a row left** shows “Later” (`text3` ground) and “Done” (`ok`), a full swipe does the one at the edge: “Done”, or “Later” for one an agent stands still for. Under Later the first is “Move Back”. The row then stays faded with “Undo” for five seconds, as in §3. VoiceOver has the same as actions of the row.
- **iPad with its sidebar**: the segmented control at the sidebar's top has “Topics”, “Sessions” and “Inbox”, and the list is in the sidebar; a session opens in the main area.
- A hub without the inbox in every domain: no tab, no side.

## 6. Plugin events

Events appear in Plugins after Automations. The plugin picture stands alone. The latest title sits over actor, source and group count.

**An event's card** is a plugin request's: the same frame, focus, keys, footer and loading (§3, §4). It opens in the drawer or a sheet from the inbox, from the plugin's history and from a message that was given the event.

- **What it says**: the title, the actor's name, the source and the time on one line, the content, its link. Then “2 earlier” as one row, folded. It unfolds in place, the newest first, ten at a time as in the plugin's history ([modules.md §6](modules.md#6-plugins)); each event unfolds under its own row.
- On iPhone and iPad the same rows and pages, at `row` height.
- **It stays as it was opened.** A newer event of the thread changes only the row in the list. Later, Done and Send take what the card showed: what came since stays on that row, alone.
- **Could not be read**: the reason with “Retry”, on both kinds of card.

**The footer has two faces.**

- At first the box, Later and Done. It turns to Send with a press in the box, with typing or with Return there. Tab passing through changes nothing. With something written it always says Send. It turns back when the box is empty and the focus has left the footer, its menus and its pages; another window or app does not count.
- The plugin's suggestion is put into an empty box on that press, selected. Left as it is, it was never written.
- Send has a line above the box: where it goes, and for something new the agent and the place. The footer grows upward and nothing moves.
- Return sends what is written; with an empty box only the button sends. On iPhone and iPad Return is a new line, and the buttons share the width under the box.

When New Topic uses a topic home, choose just the agent and device, as on the New Topic page. By default it goes where the thread's last events went, else to a new session. That is decided as the card opens.

**Sending** locks all of it. Refused, the reason stands over the box and what was written stays. Without an answer it says so, and sending the same again is the same request, so nothing is handed over twice. Where another device was first the card shows that session. On success the session takes the drawer, or is pushed, at once.

**Handed over**, the card stays under its session: Back finds it as it was, with the session's line in place of Later and Done, and the box to hand it to another one. The row has gone from the inbox without Undo.

### Where it goes

An event's card and an automation ([modules §2](modules.md)) have one button for it at the start of the [target bar](components.md#11-new-session), and one menu.

- **Two levels**: “Session” and “Topic” (the icons of the navigation) over “New” and “Existing”, the current one checked on both. An automation's “Session” is over “New Each Time”, “The Same One” and “Existing”; its “Topic” has no second level and leads to the topics there are, as an automation makes none. What there are none of is not listed, and nothing comes or goes while the menu is open. The button says both levels in one: “New Session”, “Existing Topic”.
- **“Existing” leads to the list of them**, at the same button. Until one is picked there nothing has changed, so Esc or a press elsewhere leaves it as it was. Then the button and the one picked stand side by side; the second opens the list again. A new one has the agent and the place after the button. Every choice is kept while going between them, and so is what was written.
- **The list**: the search on top without a placeholder, eight rows, as wide as `menu-max`, the same size with one hit as with hundreds. Those active last come first, the current one checked and always there. A row has the topic's icon or the session's agent, the name, and at its end the repository or the device in `text3`. The hub searches, closed sessions too. What it found before stands until the new hits are there and Return picks nothing meanwhile; an answer that comes late is dropped. At the end of the list the next ones follow. “No matching topics” and what could not be read stand where the rows would.
- After a pick the focus is in the box on an event's card, and on the button in an automation's form.
- **iPhone and iPad**: the system's menu with its submenus, then a pushed system list titled “Topic” or “Session” with its search and rows of two lines. Back without a pick changes nothing. After either the keyboard is in the card's box again. The buttons over the box touch each other, beside or under one another: each is at least 44 × 44, all the room around its words presses it, and the words of the first start where the box does. A press anywhere in the box writes. An automation's form has the buttons the same way.
