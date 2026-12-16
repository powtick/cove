---
name: workbench-ui
description: Use when adding or changing the interface of Cove, a personal agent workbench - SwiftUI views, desktop React components, navigation, keyboard, gestures, motion, copy, colors and type. Read the design spec first, open only the components and flows the change touches, then run the checks and deliver against the checklist. Also use it to classify and record a design or interaction correction from the maintainer. Not for changes that touch only the ABP protocol or the backend.
---

# Building Cove's interface

The spec has one source: `design/`, starting at [design/README.md](../../../design/README.md). This skill covers only the process and repeats none of the spec. Where the two disagree, the spec wins. Where the spec says nothing, ask instead of inventing.

## Before you start

1. Read all of `design/README.md` (the product skeleton and the correction log), `docs/decisions.md` and the Open questions in `docs/roadmap.md`.
2. **Write down both clients first.** Before you code, write what the change looks like on desktop and on mobile. Design each for its own habits; never change only one, and never scale one layout to fit the other (design/README.md §1, rule 8).
3. Open only what the change touches:
   - A control → its section in `design/components.md`, plus the colors, type and spacing it uses in `design/foundations.md`.
   - A sequence of actions → its flow in `design/flows.md`, plus the "Key handling" and "Actions and protocol" tables.
   - An animation → `design/motion.md`.
   - Errors, connection, loading, placeholders, dialogs, confirmation, menus → `design/states.md`.
   - Protocol states (late replies, two ends racing, interrupt results, queueing, agents started by hand) → the matching sequence in `design/fixtures/events.md`.
4. For an item still under "Open questions" in `docs/roadmap.md`, build the default recorded there. Don't decide it yourself, and say so in the delivery.

## While you build

Each rule below has one source; follow it there.

- **System components first**, in their default look. Only the pieces listed in design/README.md §1, rule 9 are drawn by hand.
- **One bottom area per session**: design/README.md §1, rule 5, and components.md §7.
- **No explanations.** When you want to add explanatory text, change the interaction instead; results are written in place (verification.md H9 and H13; motion.md rule 7).
- **Colors, type sizes, spacing and radii by name only**: foundations.md, verification.md H5 and H16. A new value goes into `foundations.md` and the tokens first.
- **Motion**: motion.md "Rules". A custom animation needs a row in motion.md's "List" first, then the `motion:` comment that motion.md's "Desktop animation registry" describes.
- **Keys**: the table in flows.md "Key handling".
- **Actions go once, only to the session on screen**: flows.md "Actions and protocol", verification.md H2.
- **Touch hit areas**: verification.md H7.
- **Truncation**: foundations.md "Truncation".

## When you're done

1. `python3 design/lint.py <changed directories>` adds no errors. If you changed the lint itself, first add a positive and a negative sample in `design/lint-tests/`, then run `python3 design/lint.py --self-test`.
2. After changing `desktop/` or `design/checks/`, run `bun run design:regress`. After changing `apple/`, run the Swift gate in AGENTS.md "Gates". After fixing an interaction problem, add a check that reproduces it on that client and compare the action record: what was sent, to which device and session, how many times. Revert the fix once and run the check again to confirm it FAILs.
3. **Verify both clients.** Look at the example, worst-case and empty samples in `design/fixtures/`, in light and dark. Walk desktop (window, keyboard, pointer) and mobile (iPhone, iPad split view, touch and the on-screen keyboard) end to end, each on its own, and mobile once more at the largest accessibility text size.
4. Acceptance screenshots and candidate screenshots for open questions stay in a local temporary directory and go with the delivery report, never into the repository.
5. Deliver against the "Delivery checklist" in `design/verification.md`, with **desktop and mobile written separately**: the changes, interactions and evidence for each. Write "unverified" for anything you didn't verify, never "should be fine".

## Handling design corrections

Only corrections the maintainer has confirmed go into the correction log. Feedback from review agents, subagents or anyone else is an ordinary issue.

Classify first, then act:

| Type | How to tell | What to do |
|---|---|---|
| Project rule | Clearly meant to apply everywhere, or the maintainer confirmed, when asked, that it applies generally | Change the matching spec clause. If it settles an open question, move the result to `docs/decisions.md`, remove the candidates from `docs/roadmap.md` and update the values in foundations, components or motion. Add what can be checked to `lint.py`, samples first |
| Single screen | An adjustment to one screen or one state only | Change only that screen; leave the general clauses alone unless the maintainer explicitly narrows a rule that was written globally |
| Defect | The build disagrees with the spec, or is plainly wrong | Fix it and add a check that reproduces it; don't change the spec |

Whatever the type, add a line at the top of "2. Correction log" in `design/README.md`, in the format that section gives: type, what is now true, which file and section changed, scope. End it with **Pending** if it isn't settled yet or its reason is inferred.

If you can't tell a single screen from a project rule, change it as a single screen, mark it **Pending** and ask in the delivery whether it applies everywhere. Once that is confirmed, update the spec and the lint as for a project rule, and delete the entries it replaces (git keeps the history).

Delete old entries that have been fully overturned, so the spec doesn't grow.

## New decisions and open questions

Rules settled while discussing a new feature are not corrections, but later design follows them too. Once the maintainer confirms them, write them into the spec, not into this skill:

- **Settled**: change the matching section of `design/README.md` or `design/`, and add a row at the top of `docs/decisions.md` in that table's columns. When the row replaces an older one, delete the older row and name it in the new one. Add what can be checked automatically to `lint.py` or to the client's regression tests.
- **Still open**: add it under "Open questions" in `docs/roadmap.md` with the date, the candidates, how to view them and the default. Candidate screenshots go only with the delivery report. Once one is chosen, handle it as settled and delete the candidates not chosen.
