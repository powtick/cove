# Foundations: brand, colors, type, spacing, materials, icons, copy, languages

Implementation rules: colors are defined once in the Asset Catalog (names see the tables below), font roles, spacing, and corner radii are defined in one Swift file (`Theme.swift`). View code only references names and writes no numbers. The desktop's CSS variables correspond one to one with this.

**What is a hard constraint.** The values here are the standard for hand-drawn parts (session rows, messages, the bottom area, question cards, permission cards, status dots, the mark). System controls (menus, popovers, sheets, segmented controls, toolbars, lists, navigation) use system defaults for corner radius, materials, spacing, and motion, not copied from these numbers. What must hold regardless of whether it's a system control: touch hit zones, contrast, truncation rules, copy rules.

## Brand

- **Name**: Cove. English only, written Cove in every language, untranslated and with no Chinese name.
- **Theme**: restrained, cool-toned, mostly black, white, and grey. The greys lean slightly cool; color is reserved for agent marks and status dots.
- **Style reference, the ChatGPT app**: black, white, and grey, lots of whitespace, large body text; the sidebar is flush and solid, rows highlighted with rounded corners; your own messages are light grey bubbles, agent replies are body text without a background; the bottom area is one large rounded block, send is a black round button; buttons are pill-shaped. The colors, type, and corner radii below are set by this.
- **Mark**: D, “the narrow-mouthed bay”. A nearly closed ring with a narrow opening at the top-right and a solid dot in the middle, a boat resting in the bay. Black and white only: the app icon is a near-black background (`#2A2D33`→`#0F1114`, a light-dark transition in the same hue), a white ring and dot; the 16pt small mark is used in the outline; notifications use the system-drawn app icon. Other options see `design/brand/cove-logo-options.png`.
- **The brand appears in only three places**: the app icon, primary actions (send, start, allow once), and the selected state. No other brand elements in the interface, no brand-colored backgrounds, gradients, or glows.
- No brand motion such as switching animations or a signature flip.

## Colors

Background, text, and separators are one slightly cool grey scale (hue in blue-grey, very low saturation, still reading as black, white, and grey), neither warm nor cyan. The interface style is mostly black, white, and grey: backgrounds, text, separators, the primary color, the selected color are all neutral grey, with no green. Color is used only to convey meaning, in small areas: amber is needs you, red is errors and failed icons and red actions that lose things (“Remove Node”, “Delete” in confirmation dialogs; errors don't fill red, see [states.md §1](states.md#1-errors)), green is success, passed, added, agent marks use each one's own color. The file panel's git marks have their own set (“Git marks” below): deletion is a grey strikethrough, not red. Green is defined only in semantic color variables (`ok*`, `add*`, `diff*`, `syn*`, `git*`), system color variables (`system*`, only used on switches, see “Switches follow the system” below), and resource usage variables (`res*`, see “Three-tier resource usage colors” below); lint H12 checks. Diff, code highlighting, and the terminal use their own content palettes, used only inside content blocks.

**Values in one place only**: each name has one value under `color.light` / `color.dark` in `design/tokens/tokens.json`, `scripts/gen-tokens.py` generates the desktop's `tokens.css` (`bun run check:tokens` verifies nothing is left ungenerated). Here only names and where they're used are written, no color values; the Asset Catalog and `Theme.swift` use the same camelCase form (`line-strong` → `lineStrong`).

| Name | Used for |
|---|---|
| `page` | The browser dev panel's canvas (in the app it's the system window background) |
| `win` | The details area's background (conversation, title bar) |
| `canvas` | The module pages' background (settings, devices, automations): light grey in light mode, holding white `surface` cards, same as `win` in dark; not used on the conversation page |
| `side` | The sidebar's solid background (desktop, iPhone, iPad); the command background inside a permission card |
| `surface` | The new session page's composer, cards, settings groups (solid), dialogs; the bottom area's solid background when transparency is reduced. In dark it is one step lighter than `win`, floating up on brighter surfaces |
| `fill` / `fill2` | Hover, pressed on desktop, code block background / inline code background, your own message bubbles, secondary buttons |
| `sel` | The sidebar's current row, the current child in a topic tree on either client, the icon rail's current module, the selected option in a card (numbered rows, form option blocks) |
| `press` | What is being tapped on iPhone and iPad: a row, a button, a menu's row ([motion](motion.md) rule 9) |
| `hair` / `hair2` | Separators, secondary button borders (thickness see §Spacing and sizes) |
| `lineStrong` | Splitter hover, the connecting lines of the devices module's topology (dashed when offline or unreachable, color unchanged), the border of the selected card and of several cards of the same device lit together |
| `ring` | The keyboard focus ring (neutral grey, not the system accent) |
| `text` / `text2` / `text3` | Titles, interface text, session list repository and session rows / secondary rows, tool rows, times, device and worktree rows, idle session rows / disabled, a repository's branch and a pinned one's place, offline hollow status rings (`text3` doesn't hold content that must be read, and is ≥ 4.5:1 even on `surface`; when a row is filled with `fill`, `sel`, etc., the row's `text3` changes to `text2`) |
| `prose` | Conversation body (agent replies, bubbles, mail, the reader), one step lighter than `text`; titles stay `text` |
| `accent` / `onAccent` / `accentFill` | Primary button backgrounds, the send button, the current segment of segmented controls, check marks, the number squares of selected options in question cards / the text and check marks on them (white background and black marks in dark) / lightly emphasized background (“Recommended”) |
| `knob` | The switch knob (white in both themes) |
| `markFg` | The glyphs of monochrome marks and the terminal mark |
| `domain1`–`domain6` / `onDomain1`–`onDomain6` | A domain without a logo: the soft round ground and the first character of its name on it. Which one comes from the domain's id (`design/usecases/domain-name.json`), so it is the same on both clients and joined domains differ (up to six); none is green, and they say nothing about state |
| `scrim` / `glass` / `glassEdge` / `menuGlass` | Dimming behind dialogs; the glass of the bottom area and the iPad bottom capsule, and its top inner highlight; the menu's frosted glass (see §Materials) |
| `synKeyword` / `synString` / `synConstant` / `synComment` / `synFunction` | Code highlighting (the desktop uses shiki's CSS variable theme, the iPhone's highlighter colors by the same set of names, one set for both ends; a content palette, used only inside code blocks) |
| `diffAdd` / `diffAddBg` / `diffDel` / `diffDelBg` | The diff in tool rows and the file panel's “view a comparison”: added, removed (a content palette, used only inside diff blocks) |
| `term` | The terminal surface's background, pure white `#ffffff` in light, `#17191d` in dark. The ANSI palette and selection colors are under `terminal` in `tokens.json`, used only on the terminal surface |

The primary color is black and white.

**Switches follow the system.** Mostly black, white, and grey: the system's highlight color is used only for the switch's on state, everywhere else is neutral.

- Switch on: on desktop it's the system accent `systemAccent` (the Electron main process reads it with `systemPreferences.getAccentColor()` and listens for accent changes, writing them into CSS variables through the bridge; in a browser it uses CSS `AccentColor` first, falling back to system blue; macOS switches *are* the accent color). On iPhone it's the system green `systemSwitch` (SwiftUI `Toggle` default, explicit `.tint(.green)`). Switches in settings and in a form all follow this. The desktop's dev panel can switch among several system accents (blue, purple, orange, graphite) to see the switch under each.
- The rest is neutral: radio and checkbox check marks (question cards, forms, choices in settings, menu check marks) are `accent` with an `onAccent` dot or check (white background with black check in dark, black background with white check in light); the keyboard focus ring is neutral grey `ring`; primary buttons, the sidebar's current row (`sel`), and segmented controls are neutral. The iPhone app's AccentColor is set neutral (white in dark, black in light), so system controls' check marks and selection marks follow in black and white.
- Option blocks (forms, choices in settings) have no border: unselected shows only a hollow circle or square in front (`text3`, stroke `stroke.selected`); selected fills the whole block with `sel` and fills the circle or square solid (`accent` with an `onAccent` dot for radio, a check for checkbox); hover and pressed are `fill`. Numbered rows in question cards work likewise (selected fills `sel`, the number square inverts, components §8).
- System colors are used only on switches, checked by lint H12. The meanings of amber, red, and green don't change.

| Name | Used for |
|---|---|
| `systemAccent` | Desktop switch on; follows the system accent, system blue when the system gives none |
| `systemSwitch` | iPhone switch on (iOS system green) |

Status colors are only for status marks: the mark at the end of a session row (the same mark at the end of a folded device, repository or worktree row, of “N more” and of the sessions in topics, and beside the number of a session's sent-out ones), the dots of background items, and the dots in Automations and the devices module:

| Name | Meaning |
|---|---|
| `run` | Running: a three-quarter arc turning, as bright as body text (`text`'s value), `spin` across and `dot-ring` thick; the one status that is not a dot (outside the conversation: session rows, folded devices, repositories and worktrees, worktrees in the new-session project menu, scheduled-task runs) |
| `wait` | Needs you: a solid amber dot (the only warm color in the interface, used only on this dot; cards don't use amber, draw no side lines, borders, or fills; doesn't move) |
| `err` | Error / failed / connection dropped: a solid red dot; red means failure only |
| `ok` | Done-unseen (this turn finished and hasn't been seen): a solid green dot. Also success: a test that passed (an automation's run and a backup that succeeded draw no dot) |
| `text3` | Unknown state (device offline, hub unreachable) and skipped runs: a hollow ring of the dot's size; idle (seen) draws nothing |

Rules:

- Running doesn't use green. **Running must move**: outside the conversation, running is a spinner (session rows, folded devices, repositories and worktrees, worktrees in the new-session project menu, scheduled-task runs), one turn per `duration.spin` at constant speed, with every running spinner sharing one phase anchored to a common clock so they turn together at the same angle; the Working row (components §6) draws no spinner wherever it appears, including the new-session page's startup row, and moves only through the shimmer passing over its words (`duration.shimmer` one pass, looping at constant speed), and running background items draw no corner spinner; the amber, red and green dots don't move; with Reduce Motion everything stops, the spinner stays a still arc, and words are `text2` (motion "Running spinner", "Working shimmer").
- The interface writes no status words (§Copy). Distinguishable without color: VoiceOver reads the full state like “title, needs action”; when the system's “Differentiate without color” is on, the needs-you dot gets a “?” and the error dot a “!”.
- Body and background contrast ≥ 4.5:1, large text and icons ≥ 3:1. `text3` is used only for auxiliary information, never for content that must be read.
- With Increase Contrast on: `text2` and `text3` each get one step darker, separators darker, status dots get a `text`-colored outline, and idle marks are more opaque than `opacity.idle` (these values aren't in `tokens.json` yet, implemented per end for now, open design question).
- With Reduce Transparency on: all semi-transparent layers (including hand-drawn substitutes for system materials and the menu's frosted glass) become solid `side` / `win` / `surface`.
- The terminal uses its own ANSI palette (`term*`, desktop `--t-*`), used only on the terminal surface, never mixed into the conversation. Dim text such as prompts and paths is also body text that must be read, and is likewise ≥ 4.5:1 on the terminal background (light body text `#25272c`, dark body text `#d2d4d9`).
- Forbidden: colored shadows, glows, neon borders, a second accent color. Only two gradients: the Working row's shimmer (a `text`-colored highlight band about 40% wide over `text3` words) and the fade at scrolling edges (a mask); nowhere else.

**Git marks** (file panel, [files.md §2](files.md#2-file-panel-desktop)): uncommitted changes are marked per git beside file names and editor line numbers, using neither red nor amber.

| Name | Used for |
|---|---|
| `gitAdd` | Added (A), untracked (U): file names and letters, the marks on added lines in the editor (green, ≥ 4.5:1 on both `win` and `side` in both themes) |
| `gitMod` | Modified (M): file names and letters, the marks on modified lines in the editor (blue, likewise ≥ 4.5:1; besides `link`, the only blue in the interface) |
| `text3` | Deleted (D): file name struck through, the letter; a small triangle where something was deleted in the editor |

- Used only for the file panel's tree, the file page, and editor marks, meaning nothing else; a folder with changes only gets a small `text3` dot, not colored.
- `gitAdd`, `gitMod`, like `ok*`, are semantic colors; lint H12 lets `git*` through.

**Links** (§Type “Links”): `link` is the color of links in text, web and file links alike (≥ 4.5:1 on `win` in both themes); it is the only other blue and means only that the words lead somewhere.

**Three-tier resource usage colors** (the exception to “amber only for needs-you, green only for success” above): CPU, memory, and disk usage are colored in three tiers.

| Name | Used for |
|---|---|
| `resLow` | Under 70%: green (same value as `ok` in dark, one step darker in light, ≥ 4.5:1 on white and light grey bars) |
| `resMid` | 70% to 90%: yellow (lemon-leaning in dark, olive yellow in light, both distinguishable from amber `wait`; ≥ 4.5:1 in light) |
| `err` | 90% and up: red |

- Used only for resources: the resource rows of node cards and iPhone device rows, and the first level's status card in the drawer. `resLow` and `resMid` mean nothing else; `ok` and `wait` aren't used to draw resources either.
- Each row starts with a text label “CPU”, “Memory”, “Disk”, without icons. The label isn't colored; the graphic (a horizontal bar, small vertical bars per core) and the percentage are colored by tier. Each of the CPU's per-core bars takes its own tier, the percentage and its tier follow the average.
- A domain's red dot looks only at memory and disk reaching 90%; CPU busy for a while comes down, and 90% only draws red on the card (modules §4 “States”).
- In `tokens.json` they are `res-low`, `res-mid`; lint H12 lets `res*` through.

## Type

On desktop, English and digits use Geist, Chinese uses the system PingFang SC, code and diffs use Geist Mono, the terminal uses JetBrains Mono (components §10); all three ship with the app and depend on no network (values in `font` in `design/tokens/tokens.json`). iPhone and iPad use the system fonts: SF Pro, PingFang SC for Chinese, SF Mono for code. Times and counts use monospaced digits.

**Only a few steps, measured from the ChatGPT app** (the maintainer's local Mac version of the ChatGPT app, measured from 2× screenshots). The desktop interface has four steps plus a monospaced one, and the conversation body has its own step plus headings (after t3code, see “Conversation body” below): body 15/25 is one size larger than the sidebar's and navigation's 14/22, because the conversation is where reading happens and reading text should stand out more than the controls around it; typing in the composer is also 15/25, the same size as the sent bubble (after ChatGPT), so what you write is what you see sent; iPhone and iPad interfaces use only iOS system text styles, and the conversation body likewise has its own step. Hierarchy comes only from weight (400 / 500 / 600) and color (`text` / `text2` / `text3`), with no extra sizes. Anything not written in the tables falls into the nearest step. `type.scale` in `tokens.json` is exactly the two tables below, and each role can point to only one step; desktop code uses only desktop size classes like `text-caption`, desktop CSS only `var(--text-<role>)`, and any other size (including Tailwind arbitrary values and `text-sm`) is an error under lint H16.

**Desktop**

| Step | Size/line height | Where used |
|---|---|---|
| Auxiliary `caption` | 12/16 | Counts, small labels (device name, “Recommended”, “Optional”), a card's first row (“Question · 1 / 3”), the title bar's secondary row, code block headers' language names |
| Secondary `small` | 13/18 | Sidebar subsections and the bottom row (“Archive N”), the right panel's top bar and file tree, menus, buttons, text inside cards (question 600, options 400), group headings (settings, automations, 600) and descriptions, pills, text inside expanded thinking, confirmation dialogs |
| Main `base` | 14/22 | The title bar's session name (600), the sidebar's three levels and top entries, “Worked for 41s” and tool rows, settings rows, automations and their pages, the search field |
| Title `title` | 18/24, 600 | Whole-page titles (settings group pages, Automations), the sidebar's first row module names (“Sessions”, “Settings”) |
| Conversation body `chat` | 15/25 | Agent replies, bubbles, mail, error cards, reader body (Markdown, see “Conversation body” below); the composer of a session and the new session page (typed text and placeholder at the same size) |
| Monospaced `code` | 13/20 | Code blocks, diffs, commands, tool output (the terminal surface uses the terminal's own type size) |

- The sidebar's three levels are all 14: repository 600 `text`; branch 500 `text2`; session 400 `text`, `text2` when idle (components §1).
- Cards: first row `caption` `text2`, question `small` 600, options `small` 400.

**iPhone**: same reasoning as desktop, list rows and body at the same step, cards and secondary information one step smaller.

| Style | Size/line height | Where used |
|---|---|---|
| largeTitle | 34/41, 700 | The large titles “Topics”, “Sessions” and “Manage” (only a tab's first page has one) |
| title2 | 22/28, 500 | The new-session question (“What should we do in harbor?”) and the iPad's empty detail (“Topics” or “Sessions”) |
| headline | 17/22, 600 | Titles of pushed pages and sheet top bars (centered) |
| body | 17/22 | The session list's repositories (500) and sessions (400), a topic's sessions, the composer, tool rows, settings rows and group names above cards (`text2`), the rule in an automation's row (500) |
| Conversation body `chat` | 17/25 | Agent replies, bubbles, mail, error cards, reader body (Markdown, see “Conversation body” below) |
| subheadline | 15/20 | The session list's worktrees and repository filter, card questions (600) and options, secondary lists, buttons |
| footnote | 13/18 | The session list's devices, times, counts, small labels, a card's first row, description rows |
| Monospaced `code` | 13/20 | Code, diffs, commands, tool output |

- System controls such as menus, sheets, switches, and system lists follow system defaults, with unchanged sizes. Inline code is monospaced on both ends, the same size as the surrounding text.
- Session list rows follow the iOS list's default height, at least 44, growing with the text.
- In SwiftUI, fonts are defined by role in `Theme.swift`, the roles being the styles above; views write only role names, not sizes.

**Conversation body** (Markdown, laid out after t3code's conversation typesetting; the same rules on both ends, each using its own steps):

| | Desktop | iPhone |
|---|---|---|
| Body | `chat` 15/25, `prose` color; 10 between paragraphs and between blocks | `chat` 17/25 (MarkdownUI applies Dynamic Type once to the base size), 10 after paragraphs |
| Headings H1 / H2 / H3 / H4–H6 | `h1` 20, `h2` 18, `h3` 16, `h4` 15 (same as body, distinguished only by weight), all 600, line height about 1.3, `text` color; 20 above, 8 below | `h1` 21, `h2` 19, `h3` 17 (H4 and down same as H3), semibold; 16 above, 6 below |
| Lists | 4 between items; round dots, nested switching to hollow circles then squares; ordered lists with monospaced numbers, nested switching to letters; task lists are read-only checkboxes (`accent` check), completed ones not struck through | Same as desktop, 6 between items |
| Quotes | 2px `lineStrong` vertical line on the left, text `text2` | Same |
| Inline code | Monospaced, same size as surrounding text, `fill2` background, `item` corner radius | Same |
| Code blocks | `code`, shiki highlighting (`syn*`); a `code-head`-high header row: language name on the left (`caption` `text3`), copy on the right ([states.md §8](states.md#8-copy)); with no language the header has only copy; `fill` background, `hair2` thin border, `card` corner radius; horizontal scrolling | 13pt, syntax highlighting, colors the same `syn*` set as desktop (one set each for light and dark, following appearance); header ≥ 44 high: language name, “Wrap”, copy; horizontal scrolling by default, “Wrap” toggled per block |
| Tables | Header 600 with a `hair` line below, `hair2` between rows; cells 12 left and right, 6 above and below, first and last columns flush with the body; horizontal scrolling when too wide | Columns share the width and wrap when they fit; horizontal scrolling only when they don't, column width capped at 220, fading at the right |
| Links | `link` color with a thin underline (the underline at 45% of the color, full under the pointer); web links and file links look the same and carry no icon. A file or folder link keeps its words as written: a link's title, a path in inline code in monospace, or a full path in plain text in the text's own type; it opens in the file panel ([files.md §6](files.md#6-file-links)) | Same; it opens the file page or the folder's “Files” page |
| Separators, images | Separators `hair`, 20 above and below; images are thumbnails, tapped to view large ([states.md §5](states.md#5-dialogs)); only images carried by the reply itself are drawn (`data:`), web images are written as links (the image's description, or the address when there is none) and never loaded: reply content is untrusted and auto-loading would leak data carried in the address | Same |

- Bold is 600; no italics (`*italics*` is typeset upright as usual). `**Chinese**` touching Chinese punctuation and mixed Chinese-English text break per CommonMark plus CJK rules (`remark-cjk-friendly`), so raw `**`, `|`, `>` never appear on screen.
- During streaming, unfinished blocks are completed before drawing (no flashing raw text); formulas and mermaid are not done for now and show as code blocks.
- Parsing uses existing libraries, one standard on both ends (CommonMark + GFM): desktop `react-markdown` + `remark-gfm` + `remark-cjk-friendly`, with shiki loading highlighting on demand; on iOS `swift-markdown-ui`, with code highlighting done by HighlightSwift. On both only `~~` strikes text through, because a single `~` starts a home path (`~/a.md、~/b.md`). Don't write your own parser or highlighting rules.

**Following the system text size**:

- **iPhone / iPad**: each role hangs off a system text style. The text styles use the system font (`Font.body` and so on): after the user increases the text size under Settings → Display & Brightness → Text Size or in Accessibility, text grows along, Chinese in PingFang too. The layout follows: line heights aren't fixed, at least 44, rows grow with larger text; icons, marks, and status marks scale up with `@ScaledMetric`; at accessibility text sizes (above AX1), session titles can wrap to two lines, the status mark staying at the row's end. In the [topic tree](topics.md#8-iphone-and-ipad), the title and place wrap below the controls at all accessibility sizes.
- **Large text acceptance**: on iPhone or the simulator switch among the default, extra large, and accessibility sizes, checking that text on the home screen, session page, cards, and settings doesn't overlap or truncate. `tokens.json`'s `type.dynamic` records the text styles at each step.
- **Desktop (Electron)**: macOS's “Text size” setting applies only to some system apps, and Electron can't follow it. The native “View” menu has Zoom In, Zoom Out, and Actual Size (⌘+, ⌘−, ⌘0), scaling the whole interface with Electron's `zoomFactor`, remembered across launches; the window still shows no shortcuts.

**Other sizes on both ends**:

- Icons and agent marks follow the text they sit in.
- Spacing, padding, and corner radii are the same on both ends; a pill button's corner radius is half its height.
- Heights of controls and rows are taken by name (§Spacing and sizes): on desktop the sidebar row `row`, a numbered card row `ask-row`, a button in the bottom area `button`, an input field `field`; touch at least 44 (hit zones are a hard constraint), growing with the text.
- System controls (menus, segmented controls, settings lists, alert boxes, switches, search fields, navigation large titles) use each end's system defaults.

Rules:

- Only three weights: regular (400), medium (500), semibold (600); the iPhone large title uses bold (700) per iOS.
- Numbers (times, counts, `+84 −12`, version numbers) use monospaced digits `.monospacedDigit()`.
- Times have six forms, all in `design/strings/format.js` shared by both ends; which one is used depends on the place:
  - **Short format** (`shortTime`): where the place is narrow, just to gauge how far away. Within 1 minute “now”, within 1 hour “3m”, within 1 day “5h”, within 7 days “2d”, older a date “Nov 29”. The iPhone devices module's last-seen and pairing times use it; session and archive rows carry no time (components §1).
  - **Relative time in a sentence** (`relativeTime`): within 1 minute “just now”, within 1 hour “3 min ago”, the same day the clock time, yesterday “yesterday”, within 7 days the weekday, older a date. A device card's “Last online” and pairing times use it.
  - **Clock time** (`clockTime`): “08:52” on messages, receipts, action records, and notifications, 24-hour in both languages, calculated in the domain's time zone.
  - **Date and clock time** (`dateTime`): desktop approval cards show the localized date and 24-hour time for sources and time fields, including future changes. Show the year when it differs from the current year in the snapshot’s time zone.
  - **Run timer** (`runTimer`): “0:43”, “1:02:16”, only in a running session.
  - **Worked for** (`duration`, `toolTime`): a turn writes “2m 14s”, under 1 minute seconds only; a tool row under 10 seconds keeps one decimal, “1.8s”.
- Chinese line length: the body container width `content` (two cells on each side), the desktop `chat` line about 48 Chinese characters. Narrow screens reflow; only code blocks, wide tables, and the terminal can scroll horizontally.
- No italics, no all caps, no small labels with letter spacing.

## Spacing and sizes

Spacing is a multiple of `space.unit` (8) in `tokens.json`, plus a half step `tight`; a few hand-drawn blocks have their own names (`card-top`, `card-bottom`, `code-x`). Spacing within a group is smaller than between groups. Component sizes such as row heights, widths, marks, and icons are in `size.desktop` / `size.touch` (CSS `--spacing-*`); below only names and rules are written, no values repeated; the only hard-coded one is the 44 touch hit zone.

| Scene | Rule |
|---|---|
| Sidebar (Mac) | Width `sidebar` (draggable, `sidebar-min`–`sidebar-max`), flush; rows are `row` high, 0 between rows, a device in a `device` slot; device, repository and worktree from the same edge, a worktree's branch glyph in the folder's column, every session one step in with its mark under the worktree's and the repository's names; no guide lines (components §1) |
| Session list (iPhone) | Row height `row` (≥ 44), growing with text, a device in a `device` slot, `s2` left and right; the same edges and steps as on Mac, at most four steps for senders; no separators, no guide lines |
| Sidebar (iPad) | Width `list`; rows ≥ 44 |
| Icon rail (desktop) | Width `rail`, each item `rail-item` square, icon `rail-icon`; the domain filter's logo `domain`, all of them together `domain-group`, in its menu `domain-item` |
| Plugins (desktop) | The home page `gallery` wide, a plugin's page `content` |
| Right panel (desktop) | Opens `reader` wide, draggable between `reader-min` and `reader-max` while the conversation keeps `content-drag-min`; docks beside the conversation when the window fits the icon rail, a docked sidebar up to its default width (a narrower or folded sidebar counts at its actual width), `reader`, and `content-min` (1440 wide with a default sidebar). Dragging the sidebar wider keeps the panel docked at its width and takes the extra width from the conversation; on narrower windows the panel fills the details area; the file panel and an attachment can enlarge over the whole window (files §1) |
| Between messages | A question and an answer form a group, grouped by distance: from your message (mail and scheduled-task messages likewise) to the first block of the agent's turn below `reply-gap` (20), from this turn's last block to the next message of yours `turn-gap` (40); between blocks within a turn two cells, between tool rows 0 (row height `row`). Hover-only actions float in these gaps and the space beside them, taking no extra height (components §6) |
| Bottom area | The card is a separate box above the composer, one cell apart; card padding `card-top` above, `card-bottom` below, two cells left and right; the composer row, queue rows, and the new session page's composer one cell above and below and two cells left and right, monospaced content `code-x` left and right |
| Controls in the bottom area | Send button `send`; numbered card rows `ask-row`, 0 gap, number squares `index`; button height `button`, gap `button-gap`. On touch these names are each one step larger in `size.touch` (the send button's graphic `send`, the hit zone padded to `hit`); padding and spacing as on Mac |
| Devices module (Mac) | The topology breaks into three tiers by canvas width (`breakpoint`'s `topology-l` 1060, `topology-m` 900, `topology-s` 696): at the wide tier node and client cards are `topology-card` wide, the hub card `topology-hub`, with `topology-wire` left between columns for lines; the middle tier adds `-m` to the same names; the narrow tier node cards `topology-node-s`, client cards `topology-client-s`, hub card `topology-hub-s`, lines `topology-wire-s`; narrower than `topology-s` the hub card is on top with node and client columns below. The drawer is a fixed `drawer` wide (372), pushing the canvas aside (modules §4). On iPhone the vertical line under the hub card is `spine` |
| Marks, icons, status dots | Marks `mark` (the agent logo enlarged in the middle of the new session page `mark-hero`; the device capsule in “Choose Environment” `chip` high), line icons `icon` / `icon-sm`, status dots `dot`, the ring around them `dot-ring`; the touch set is larger and scales with the system text size using `@ScaledMetric` |
| Touch hit zones | Hand-drawn tappable elements ≥ 44×44pt (`hit`, the graphic can be smaller with the hit zone padded), not overlapping neighbors |
| Mac pointer hit zones | ≥ `hit` high |

## Pointer

Everywhere clickable on desktop shows a pointing hand (`cursor: pointer`): buttons, icon buttons, pills, menu items (including checkable items and submenu items), list and tree rows (session, device, repository and worktree rows, settings groups, task rows, device cards), segmented controls, switches, tabs, links, clickable titles. Unavailable ones (`disabled`, `aria-disabled`) go back to the arrow. Text input is an I-beam, column splitters are resize cursors, the terminal surface uses the terminal's own. It is given globally by element and role in one place (`app.css` “Pointer” in `desktop/`), not written on individual components; elements that only have a click handler get a suitable role first (the screen reader recognizes them too). iPhone has no pointer; iPad with a pointer uses the system hover effect (`.hoverEffect`) and doesn't change the cursor itself.

## Corner radius

One name per role, values in `radius` in `tokens.json` (CSS `--radius-*`, desktop Tailwind `rounded-*`); values aren't written here. Hand-drawn parts (after the ChatGPT app): the bottom area and the new session page's composer use `composer`, bubbles `bubble`, the four card kinds (question, permission, plan, form) `ask`, settings groups, small blocks and code blocks in the conversation `card`, dialogs and confirmation boxes `dialog`, menus and the permission command `menu`, sidebar rows and numbered rows `row`, input fields `field`, number squares `index`, small elements such as inline code, thumbnails, and attachment blocks `item`, small labels `tag`, buttons, choice buttons, and the send button `pill` (a capsule, half the height); on iPhone menus are `menu-touch`, the grouped lists in sheets (“Choose Environment”, settings) `group`. Inner radius = outer radius − padding, at least `index`. System popovers and windows use system radii.

## Materials and elevation

- **The desktop sidebar uses a solid `side`**: the icon rail and sidebar are both solid, with a permanent `hair` vertical line between them and the details area (`win`); no system sidebar material (vibrancy). With the sidebar folded away (and in the devices module) the icon rail takes the main area's ground instead, keeping its `hair` line ([modules](modules.md) §1).
- **The iPhone and iPad sidebar uses a solid `side`**, not the floating glass sidebar that 26 enables by default (when implementing, turn off `NavigationSplitView`'s default background and use `side`).
- **The rest of the shell uses system materials**: toolbars, system sheets, popovers use system defaults. Desktop menus are hand-drawn, frosted glass by default ([states.md §7](states.md#7-menus)).
- **Module page backing**: the page background of settings, devices, and automations is `canvas`, groups and cards are `surface`: in light, white cards on light grey, in dark, on brighter surfaces. The conversation page and new session page remain `win`.
- **Content is solid**: messages, code, permission commands, questions, the terminal are all on predictable solid colors.
- **The bottom area uses a system material**: messages scrolling under it show through a little. On 26 use Liquid Glass (`glassEffect`), earlier systems `.regularMaterial`; with Reduce Transparency on, switch to solid `surface`. Questions, commands, and the composer inside it are still solid text.
- No two semi-transparent layers stack. No hand-drawn glass between the bottom area and a card.
- **Cards and forms keep only the outer frame**: the five card kinds (components §8, §9) have only that one thin border outside and nothing nested inside: option rows, option blocks, and number squares have no border, text and number fields are `fill` background, `field` corner radius, with no border or shadow, and a `ring` when focused. Inside the bottom area the card and the composer are two blocks, and only the one holding the focus has a shadow (`dock`), the other `dock-rest` (only a thin border and a top inner highlight); when the focus is in neither, it counts as the card's. In dark, when the two blocks are adjacent, the focused one uses `dock-pair`, dropping the large distant shadow so the seam doesn't go black (`dock-pair` in light is the same as `dock`).
- **Highlight fills and shadows fit the surface they're on**: option blocks, pills, and rows' hover, pressed, and selected fills and their shadows all stay inside their container (bottom area, card, menu, popover, group, sheet): at least one padding from the container's edge, with concentric corner radii per “inner radius = outer radius − padding”; not pressing on the container's thin border, not clipped by a container corner, the shadow not crossing the container's edge onto the outside or a neighboring block. A row flush with the container's edge (like the “Background N” row at the top of the bottom area) also indents one padding before filling. Check this on both ends and in light and dark.
- With Reduce Transparency on, all of the app's own semi-transparent layers become solid.
- **Scrolling edges fade, never hard-cut**: when content scrolls under the title bar, the sidebar top, or the navigation bar, the top and bottom edges fade (conversation `fade`, lists `fade-list`). The title bar has two states: no bottom edge when not scrolled; once scrolled, a `hair` bottom edge and a `win` 85% background with background blur (solid with Reduce Transparency). iOS uses `scrollEdgeEffectStyle(.soft)`.

**Elevation** (`shadow` in `tokens.json`, the same meanings on both ends; no more `float`):

| Name | Used for |
|---|---|
| `xs` | Small controls: switch knobs, the current segment of segmented controls, the × in an attachment's corner; the block lifted while reordering the session list (components §1) |
| `raised` | Small blocks in the conversation (plan document block, error card), settings groups, device cards, the blocks on an automation's page |
| `dock` | The bottom area (composer, cards; when both are there only the focused one, the other `dock-rest`, `dock-pair` when adjacent in dark, see “Cards and forms keep only the outer frame” above), the new session page's composer, the first launch card |
| `pop` | Menus, popovers, the slash command table |
| `modal` | Dialogs, the sidebar covering the details |

- Dark relies on brighter surfaces (`surface` one step lighter than `win`) plus a 1px top inner highlight, with shadows only assisting; light relies on a 0.5px thin border and a very light shadow, with the shadow's dark opacity no more than 0.18 (the regression check verifies).
- iOS: `raised` is a very light shadow (radius 2, offset 1, 4%), `dock` uses `glassEffect` (glass adds no shadow of its own, `dock-rest` and `dock-pair` aren't distinguished on iPhone), `pop` and `modal` are handed to the system's menus and sheets.
- Desktop `shadow-*` utility classes take values through `--elevation-*`, applied only in the light theme (`scripts/gen-tokens.py`).

## Icons and marks

- General icons use SF Symbols (the desktop uses lucide), one weight (regular), sized after the font role of the text they sit in (touch uses `@ScaledMetric` to scale with the system text size, see §Type), colored after the role of the text they sit in, not colored separately.
- **Repositories use a plain folder icon** (desktop lucide `Folder`, SF Symbols `folder`), without branch or git elements, after their chevron. **Branch glyphs only in the session list**: a worktree row has a branch glyph (lucide `GitFork`, SF Symbols `arrow.triangle.branch`), the primary checkout's own row (once moved below a worktree) `GitBranch`; the title bar's secondary row, the new session page's folder button, and a scheduled task's “Action” write the branch name with no icon in front. **Devices in the list carry their domain's logo**, and while one domain is shown their hardware mark (`HARDWARE_MARKS` in `design/tokens/marks.js`: laptop, Mac mini, Mac Studio, server, desktop), drawn at the icon size in the current colour like the line icons; the devices module keeps its platform logos.
- **Agent marks** are bare brand glyphs in their own colors. A badge on a plugin or automation uses that agent's monochrome glyph on a solid circle, 46% of the large image and offset 14% beyond its lower trailing corner. Cut a narrow gap through to the row. Claude Code uses #D97757, Codex #2A2A2A, Antigravity #4F6BED and terminal #6B6B6B, with white ink. Dark Codex reverses to black on white. Use Lucide `Zap` and SF Symbols `bolt` for every automation. Use the same surface, hairline, corner radius and icon size as a plugin without a logo. A trigger uses a clock for a schedule or the installation’s mark for an event.
- **Domain logos**: the picture its hub keeps, drawn as a circle with a 0.5 `lineStrong` line just inside its edge (so a white logo keeps its shape on a white ground) and no frame around it; without one, the first character of the name, 600 and half the circle tall (part of the drawing, not one of the interface's type sizes), on the domain's own tint (`domain1`–`domain6`, `design/usecases/domain-name.json`). Several share a square of 30 parts (`domain-group`): two are 18 across on the diagonal, three are 16 in a triangle, both with the later one on top and a transparent gap of 1.5 cut around it; four are 15 and fill the square. Only on the domain filter and its menu, and before the domain's name on the hub's page (modules §1, §4).
- **Nothing is drawn on an agent mark.** In a composite inbox icon the agent is itself the badge on the plugin or automation. A session's status mark sits at the end of its row (components §1), in a cell `spin` wide: running the `run` spinner; needs you, error and done-unseen solid `dot` dots (`wait`, `err`, `ok`); unknown state (device offline, hub unreachable) a hollow `text3` ring of ring thickness `dot-ring`; idle (seen) draws nothing, and the agent mark drops to `opacity.idle` in its own colors (never turned grey). The same marks are used at the end of a folded domain, device or repository row and in the scheduled task list and run history. Agent marks elsewhere (the session title bar, session pickers) carry no status mark; one standing for a session fades with it.
- **Device icons** (the title bar's secondary row, the new session page's target bar): Mac mini, server, laptop, in SF Symbols; the devices module uses the platform logo in the next item.
- **Platform logos**: the icons of cards in the devices module, iPhone device rows, and the drawer's name row (the hub card writes it before “Hub · device name”) are drawn by platform: Apple's mark shared by macOS and iOS / iPadOS, one each for Linux and Windows (Windows prepared, waiting for a client). Monochrome, following the surrounding text color like the line icons beside them, the same shape in light and dark; same size as agent marks (`mark`). Cards write no model or system, iPhone and Mac distinguished by device name. Source Phosphor Icons 2.1.1 regular weight (MIT, https://phosphoricons.com), paths in `PLATFORM_LOGOS` in `design/tokens/marks.js`, shared by both ends; when implementing in SwiftUI make them vectors in the Asset Catalog (SF Symbols has no Linux or Windows mark).
- **The four background groups in a session** ([background.md](background.md)): Agent is a line robot (lucide `Bot`; SF Symbols has none, bring a vector of the same shape into the Asset Catalog, same approach as the platform logos), Task is a box terminal (lucide `SquareTerminal`, SF Symbols `apple.terminal`, same as the tool row “Run command”), Monitor is an eye (lucide `Eye`, SF Symbols `eye`), Schedule is an alarm clock (lucide `AlarmClock`, SF Symbols `alarm`; not a plain clock, which belongs to queued messages, and not the scheduled task module's calendar clock); “Background N” above the composer is layers (lucide `Layers`, SF Symbols `square.3.layers.3d`). Same size as tool rows (`icon` / `icon-sm`), with a status dot of size `dot` at the icon's bottom right, cut out of it by `dot-ring`, for needs-you and failed states only (running draws the plain icon with no cutout).
- No emoji as icons.

## Copy

The interface carries no hints or explanations. Where text is needed to be understood, the layout or interaction is wrong: go back and fix the layout and interaction, don't add text. Specifically:

- **Use little small text.** No grey second lines to add information (model and system, next run, “last succeeded” and the like); normal states aren't shown (online, connected, backup succeeded, task normal are all unwritten); abnormal states appear only in one fixed, formal place, elsewhere at most a dot (backup failed: one row on the hub card, the reason only in “Backups & Recovery Key”; task failed: the task page's “last failure”). Settings pages write no explanatory small text; no toasts; dialogs only in the places in [states.md §5](states.md#5-dialogs), with irreversible actions confirmed once in a dialog (states §6). An error is said once, only where it happened, phrased as in states §1.
- **States aren't written as words.** Running, needs you, error, done-unseen and offline only use the status mark at the row's end; rows carry no times (the running timer is in the session).
- **Cards don't write “who is doing what”.** A card's first row writes only the category (Question, Permission, Plan, Form, Confirmation), with the question, command, or title right below; never “Claude Code is asking”, “wants to run on the build machine”, “waited 6 minutes”. The agent and device are already in the title bar.
- **The composer in principle has no placeholder hint.** The screen reader name uses `accessibilityLabel`. The exceptions are only in the table in [states.md §4](states.md#4-placeholders): the main composer writing the object (“Reply to Claude Code”, “Describe the task”, the offline sentence when offline), a card's last row, the search field, and the pairing link field (`cove://connect?…`); that line in code is marked `design-lint: allow H13`. Lint H13 checks the code, the regression check checks on-screen placeholders.
- **Buttons carry no key hints.** No ↩, esc, ⌘↩, or number keycaps; shortcuts still work and are shown at the right of menu items (system and hand-drawn menus alike, as on macOS, not counted as hints).
- **First launch and “Join Domain” are the exceptions** (the maintainer decided on 2026-12-11): one question row above the field “Paste a pairing link to connect to your hub”, one row below “No hub yet? Run `cove hub setup`”, and on the first open of the app this is the only page, so without saying it people wouldn't know what the field is for (modules §5). No other place adds text like this.
- **Graphics instead of labels.** Queued messages use a clock icon, not “sent after this turn”; a card's options are made into whole rows that visibly can be tapped, the number drawn in a small square (number keys select by it).
- **A physical device is called a “device”** (device), not a “machine” (machine): Macs, servers, iPhones, iPads are all devices; hub, node, and client are a device's roles in a domain, and “client” refers only to the Cove App role. Lint H17 checks both ends' string tables and the String Catalog, the desktop regression checks D52.
- **Wording.** Words in the interface (string tables, screenshots, UI text in quotes in this spec) use the first two columns of the table below; code, protocol, command line, and this spec's body and `docs/` still write hub, node when talking about roles. Resources are always written “hard disk”, never “disk”. Lint H17 checks the shared Chinese string table of both ends (without hub, node, or disk); the String Catalog is checked later when SwiftUI is implemented.

  | Chinese UI | English UI | Code, protocol, command line, `docs/` |
  |---|---|---|
  | 域 | domain | domain |
  | 中枢 | hub | hub |
  | 节点 | node | node |
  | 客户端 | client | client |
  | 设备 | device | device |

- **Product wording, not colloquial.** Settings items, group names, labels, buttons, and confirmation wording use concise written nouns or verb-object phrases, reading like macOS / iOS system settings; no colloquial questions or sayings. Examples: “Daily backup retention” not “how long to keep backups”, “Running” not “going”, “Rename” not “change the name”, “Pair again required” not “you have to pair again before reconnecting”, “Unreachable” not “can't connect”, receipts write “Selected”, “Answered”, not “picked”, “answered it”. Doesn't conflict with “no explanations”: few words, accurate, formal. Lint H18 checks colloquial words in the Chinese string table (the word list is `COLLOQUIAL` in `design/lint.py`).
- **Session state names use product wording**: “needs action” (has an unanswered question or permission request), “done-unseen” (a turn finished, not yet seen), “completed”, “running”; “error” and “idle” unchanged. Notification switches, notification types, and screen reader text all use this set, and related sentences follow (“{n} sessions need action or failed”, “sessions waiting”). Don't write “needs you / waiting for you”, “done but unseen”, “done / completed”, “working”. Lint H18 checks along: “needs you”, “done but unseen”, “working” are reported when they appear; “waiting for you”, “done” are reported only in status-name usage (“needs you”, “… waiting for you or errored”, a whole sentence that is just “done”), ordinary sayings like “once a step is done” aren't reported.
- Buttons name the action: “Allow Once”, “Deny”, “Start”, “Queue”, “Steer Now”. The same action has the same name throughout.
- Receipts are written in place and state the result: “Allowed once · 08:55”, “This turn was interrupted”, “Denied”. No toasts, no exclamation marks. Copy only turns the icon into a check mark, never writing “Copied”.
- The row in the conversation for what's being done writes the concrete thing: “Run bun test”, not “Processing…”.
- An empty state is an action you can use directly (with no sessions the details area is the new session page), not a sentence of explanation.
- Titles, buttons, and labels have no trailing period.

## Truncation

| Content | Rule |
|---|---|
| Session titles | One line, truncated at the end; hover / long press to see the full name |
| Title bar secondary row “branch · device” | Fully shown when it fits. When it doesn't, the device name takes at most half (plus any room the branch leaves unused), both parts truncated in the middle by actual width, keeping the tail segment (the branch's tail, the device's trailing number) |
| Status rows | One line, truncated at the end; command-type content can be read in full once in the session |
| Repository names, branch names, paths | Truncated in the middle (`.truncationMode(.middle)`), keeping the tail segment that distinguishes them |
| Device labels | Keep the original width, at most 40% of the row; when it doesn't fit, the repository name is what gets truncated |
| Certificate fingerprints | First 8 + … + last 4, monospaced; the full text is in Copy |
| A conversation's command lines (“Compacted the context · 10:30”) | Shown whole, the rules on either side shrinking first (at least `s2` each); a line that still can't hold the words cuts them in the middle, never the time |
| The agent's notices (compaction while idle, hook errors, command output) | On iPhone and iPad shown in full, wrapped over as many lines as they need, with the time after the text |
| Numbers and times | Never truncated |
| Permission commands | Not truncated, shown in full with wrapping, copyable |

## Languages

Multiple languages supported from the start. English and Simplified Chinese first, structured so a language can be added at any time.

- **Text is maintained only in `design/strings/`.** Shared copy goes into `zh.json` and `en.json`, the two tables' keys and variables one to one. The desktop takes the same text from the generated `desktop/src/shared/strings.json` and keeps using `t()`. No Chinese in code (lint H14, H15).
- **The mobile end keeps SwiftUI lookup keys (lint H20).** `apple.json` uses English keys in `Text` or `String(localized:)` (including `%@`, `%lld`) pointing at shared entries, like `"Starting %@": { "from": "working.starting", "args": ["agent"] }`. `args` lists the variable names in the order of the Swift arguments, the word order decided by the translation. When the lookup key itself has no format specifier but takes arguments, write `kinds` in the same order (`@` a string, `lld` an integer). Percent signs in shared copy stay `%`, the generator escapes them to `%%` in Apple format strings. Sentences used only on mobile write the English key and Chinese value directly. Externally specified keys such as pushes write `en`, `zh`, and `manual: true`.
- After changes run `python3 scripts/gen-strings.py` and commit the generated files of both ends together. Don't edit `apple/App/Localizable.xcstrings` or the desktop generated table directly. On merge conflicts in generated files, merge the source tables first, then regenerate. `bun run check:generated` compares the two outputs.
- **Plurals and numbers follow the system.** “3 files” uses the String Catalog's plural variants (the desktop uses `Intl.PluralRules`); times, dates, and durations use `Date.FormatStyle` / `Duration.FormatStyle`, following the current language and region (“Tue, Dec 1”). The rule that numbers aren't truncated doesn't change.
- **Don't concatenate sentences.** A sentence with variables goes into the table whole, using placeholders (`%@`, `{t}`), so each language orders words its own way; don't join “Allowed once” + “ · ” + source into one. Separate list items with `ListFormatter` or a fixed “ · ”.
- **Capitalization follows the language.** English buttons, menu items, and titles use Title Case (Allow Once, New Session, Add Node), sentences and descriptions use Sentence case; Chinese has no such layer.
- **What isn't translated.** The product name Cove, agent names (Claude Code, Codex, Antigravity), commands, paths, branch names, and devices' system names. Names users give (session titles, renamed devices) show as they are and don't change with language.
- **Language names are written in their own language.** The language menu has “English”, “简体中文”, plus “Follow System”. Switching takes effect immediately without restarting or reloading sessions; drafts already written and the position being viewed don't move.
- **Leave room in the layout.** English is usually 30%–60% longer than Chinese: buttons, segmented controls, and settings rows are laid out for English with no fixed widths; what doesn't fit is truncated per §Truncation, never by shrinking the size or switching to a two-line button. The English interface must not leak Chinese.
- **Fonts.** English Geist on desktop and the system font on iPhone and iPad, Chinese PingFang (see §Type). In the English interface use Latin glyphs for curly quotes and ellipses, not full-width Chinese punctuation.
