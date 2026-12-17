# Acceptance

Everything here is written as a statement that can be judged right or wrong. Every item has a way to check it.

## Hard rules

| # | Rule | How to check |
|---|---|---|
| H1 | The skeleton is fixed: the home page is the session list; the hierarchy is repository → branch → session; devices are only labels; status is a mark at the row's end, never on the agent mark, no text and no time | Compare the home page screenshots of all three ends against section 1 of `design/README.md` |
| H2 | An action is sent only to the session on screen, and only once | Test doubles record calls: 2 devices, 2 sessions with the same name, 1 late reply. Interrupt on B, A receives 0 times; both ends answer the same question one after the other, and each finally shows 1 identical receipt |
| H3 | Key ownership (flows.md table): a key acts only on what has focus; async updates don't move focus | Try every focus kind in the table cell by cell. With focus in the composer / IME composing / the terminal / a button outside the card, or holding ⌘, pressing 2 sends `interaction/respond` 0 times; pressing esc in the composer rejects 0 times; pressing return with focus on Reject sends the rejection; with the card off screen (list page, sheet open) pressing a number does 0 things; after another session's result arrives, focus and selection are unchanged; pressing 2 in the terminal, the PTY receives 1 character |
| H4 | Switching surfaces or widths doesn't lose context | Note the session, surface, draft, selection and reading position → switch to the terminal and back, iPad fullscreen ↔ split view, attach / detach the keyboard → compare item by item |
| H5 | Colors come only from the palette; font sizes go through text styles; spacing and corner radii come only from Theme | Swift: `design/lint.py`. Desktop: lint checks colors, animations and font sizes (H16, only the few steps in foundations §type); spacing and corner radii follow foundations.md, compared by hand, and cannot be signed off on lint's 0 errors alone |
| H6 | High-frequency paths have 0 animation; no ease-in; a new animation needs a row in motion.md | `design/lint.py` + compare against motion.md |
| H7 | Hand-drawn tappable elements are ≥ 44×44pt (touch), with no overlap between neighbors | Check layout and tap at the edge. On iOS, hold the empty end of “Worked for” in light and dark mode. The row background must stay clear. Release to open once and tap again to close. Repeat for thinking and tool disclosures. |
| H8 | Body text contrast ≥ 4.5:1 (`text3` on `surface` counts too), passing in light, dark and increased contrast; dark alpha in light-theme shadows is at most 0.18 | lint checks the final composited color of each [design variable combination](checks/contrast.py). D126 measures the session row, [D153, D154](checks/row_contrast.py) measure the desktop task row, file names, Git letters and added/deleted line numbers. System materials and increased contrast are verified on a real device |
| H9 | No hints or explanations (status words, the card's "who is asking / how long it has waited", composer placeholders outside the whitelist ([states.md §4](states.md#4-placeholders)), button keycaps), no toasts, exclamation marks or emoji | `design/lint.py` H9, H13. H9 also checks the Chinese and English copy in `apple.json`. Regression and screenshots check on-screen placeholders |
| H10 | Truncation follows foundations.md §truncation: file paths truncate in the middle, numbers don't truncate, fingerprints use a fixed abbreviation, permission commands are shown in full | Worst-case data screenshots |
| H11 | All system settings are handled | Reduce Motion, Reduce Transparency, Increase Contrast, each on its own and then all on (4 combinations); answer a question at the largest accessibility text size; VoiceOver reads "target session, full command, each option's range, receipt" |
| H12 | Black, white and grey dominate: skeleton colors (background, text, dividers, primary color, selection color) carry no green; green appears only in success, pass and added semantic colors, content palettes (diff, code highlighting, terminal) and system colors (`system-*`, used only on switches: the desktop system accent, the iPhone system green); a system color outside switches is also reported | `design/lint.py` (HTML checks every color value including tokens, Swift checks `.green` / `.mint` and color values), tokens.json checks every color |
| H13 | No hints or explanations in the UI: composer placeholders only from the states §4 whitelist (the line in code is marked `design-lint: allow H13`), buttons carry no keycaps, status is not written as words | `design/lint.py` H13 (desktop and Swift); regression; screenshots |
| H14 | UI text is not hardcoded in code: Chinese only in `design/strings/` and the generated artifacts on both ends; code and identifiers in English | `design/lint.py` H14; the line that genuinely needs Chinese is marked `design-lint: allow H14` |
| H15 | The keys of the two string tables correspond one-to-one, and every key in `t("key")` is in the table | `design/lint.py` H15 |
| H16 | Font sizes use only the few steps in foundations §type: token roles point only at `type.scale`, desktop code and CSS use only desktop font size names, mobile uses system text styles | `design/lint.py` H16 |
| H17 | Consistent wording: physical devices are always called "device", the UI never says "machine"; in the Chinese UI, roles are "hub" and "node", and storage is "disk" | `design/lint.py` H17 (both string tables and the String Catalog; the Chinese string table additionally checks hub, node, disk), desktop regression D52 |
| H18 | Product language, not colloquial; session status names are only "needs you / done-unseen / done / running / error / idle" | `design/lint.py` H18 (the Chinese copy in `zh.json` and `apple.json` share one vocabulary) |
| H19 | Errors follow [states.md §1](states.md#1-errors): said once where the error happens, one plain sentence + one action + details; no raw error codes on screen; error text is selectable; failing to reach the hub is said once in the bottom area; Markdown is rendered, with no raw `**`, `|`, `>` on screen | Desktop regression, checked in the App on mobile |
| H20 | The literal lookup key of a Swift localization call must be registered in `design/strings/apple.json`. Only keys used by code are checked | `design/lint.py` H20, call scope and [exclusion list](checks/swift_strings.py) in the [automated checks list](../docs/architecture/checks.md) |

H2–H4 are written as automated tests whose evidence is the **action record** (what was sent, to whom, how many times, where the receipt came from); anything with only a screenshot is recorded as "unverified". The fixed color combinations of H5, H6, H8, part of H9, H12–H18 and H20 are checked by lint, H19 by regression. H7, H8 and H11 need real-device or simulator evidence; anything not tested is written as "unverified".

## Automated checks

| Tool | What it checks | What it doesn't check |
|---|---|---|
| `python3 design/lint.py` | H8 checks light and dark foregrounds and backgrounds per the [color spec](foundations.md#colors), including the sidebar's normal, hover and selected states, the resource strip's translucent track and the terminal selection. The rest is described at the top of the file. The targets are desktop `desktop/src/`, the shared design variables design/tokens/tokens.json, the string tables design/strings and all Swift in the repository: raw color values and numbers in Tailwind arbitrary values, spacing that isn't a multiple of 8, system colors and hardcoded font sizes (Swift), ease-in, animation registration and events with 0 animation, hardcoded durations, toasts, exclamation marks, emoji, green (H12), composer placeholders (H13), Chinese in code (H14), key alignment of the two string tables and whether `t("key")` exists (H15), retired words in the string tables and the String Catalog ("machine"; hub, node, disk in the Chinese string table, H17), colloquial words in the Chinese string table (H18), font sizes only from the few steps in foundations §type: token roles point only at `type.scale`, `type.dynamic` spells out the iOS styles, desktop code uses only desktop font size classes, desktop CSS `font-size` uses only `var(--text-…)` (H16) | Hit areas, actual rendered contrast, key ownership, truncation, layout; whether translations read well |
| `python3 design/lint.py --self-test` | lint itself: the positive and negative samples in `design/lint-tests/` | — |
| `bun run design:regress` ([regress.py](checks/regress.py)) | Runs the desktop's actual React UI in Vite with Playwright. Independently runnable checks have unique numbers across suites. The runner rejects duplicates before opening a browser. The D group checks the list, projects and worktrees, new session, conversation, cards, terminal, background, file panel and `@` candidates, keyboard, pairing, devices, models and scheduled tasks using samples and action records. The Q group ([quality.py](checks/quality.py)) checks Markdown, contrast, motion, layout, errors and offline states | The Electron shell, integration with a real hub, the mobile UI |
| Run `swift test` and `swift format lint --strict -r App Sources Tests Package.swift` in `apple/` | CoveKit tests and Swift format checks | SwiftUI layout, gestures and system settings need the simulator or a real device |

After changing `desktop/` or `design/checks/`, run the desktop regression. After changing mobile, run the Swift gate. After changing a lint rule, first add a positive and negative sample pair in `lint-tests/`. After fixing an interaction problem, add a reproducing check to the corresponding client; once written, deliberately revert the fix and run it once to confirm the check FAILs (the assertion must test the problem itself: count, target, full value, not just "whether"). 

## Sample data

The [sample directory](fixtures/README.md) provides example, worst-case and empty samples and session content. `events.md` is the protocol event sequence E1–E12: a late reply, two ends racing and the rev correction, a stale notification, closing, interrupt results, queueing and steering, creation and mail, starting an agent by hand in Cove's terminal, pairing, two questions in the same session, send errors and resend, and an agent stopped on its own screen. Used by test doubles.

The native ends additionally generate **1 session** and **1,000 sessions** (script-generated is fine); the 1,000-session one is used to check dropped frames when scrolling and during output (Instruments, one frame is 16.7ms at 60Hz and 8.3ms at 120Hz).

Per-field rules: titles truncate at the end; repositories, branches and paths truncate in the middle; numbers and times don't truncate; permission commands wrap in full.

## Delivery checklist (before a development agent submits a UI change)

- [ ] State desktop and mobile changes and verification separately (which components / flows changed on each end, and which items of `design/README.md` and `design/` they correspond to; confirm both layouts and interactions are designed for their own platform's habits, not simply scaled).
- [ ] Run every new or changed state; be able to say what action was sent, to whom, and how many times.
- [ ] Try touch, a hardware keyboard, the desktop terminal and a Chinese input method according to the actual change; the draft and reading position are not lost.
- [ ] Common behavior uses system components; hand-drawn parts have a stated reason, hit area, VoiceOver name and color source.
- [ ] New animations have a corresponding row in motion.md; high-frequency paths have 0 animation; Reduce Motion has a matching effect.
- [ ] Seen in the narrowest container, the worst samples, light and dark, and the largest font size; anything needing a real device names the device or says "unverified".
- [ ] Acceptance screenshots and candidate screenshots for open design questions stay in a local temporary directory and go with the delivery report, not into the repository. Items open for design review state the default chosen this time.
- [ ] `python3 design/lint.py <changed directory>` adds no errors; the desktop regression and the mobile Swift gate have been run for the scope of the change and all pass.

## Review record format

For each problem:

```
[needs changes|suggestion] device / input method · component
Sample: worst.json, session s4
Steps: ...
Expected: ... (cite the spec item)
Actual: ...
Evidence: screenshot / call record
```

Write the conclusion item by item as "pass / needs changes / unverified"; in a partial review write "not in scope this time" for items not covered. A wrong session, duplicate execution, lost input or an incomplete authorization scope shown on screen is directly "needs changes".
