---
name: workbench-ui-review
description: Use to review a delivered design-spec or UI change in Cove, a personal agent workbench, or to recheck a reported interaction regression. Set the scope first, compare against design/README.md and the clauses in design/, walk the affected flows again from the real entry points, and give each item pass / needs changes / unverified / not in scope with its evidence. A read-only review - no code changes unless explicitly asked.
---

# Reviewing Cove's interface

A review asks whether the work follows the spec and whether it works, not whether it suits personal taste. Every conclusion points at a spec clause and its evidence. Problems in the spec itself go in a separate "Spec problems" list, apart from implementation problems.

## Prepare

1. Read `design/README.md` and `design/verification.md` (hard rules H1–H20, automated checks, the delivery checklist and the review record format).
2. **Set the scope first.** Look at the change (`git diff` or the delivery notes) and state one of these at the top of the report:
   - **Partial review**: only a few components or one or two flows changed. List the affected components, flows and hard rules and walk only those; write "not in scope this time" for the rest.
   - **Full review**: a new version, a large change, or a request for a full review. Walk all of H1–H20 and the three key flows below.
3. Read the in-scope sections of `design/components.md`, `design/flows.md` and `design/motion.md`. For protocol states, also read the matching sequence in `design/fixtures/events.md`.
4. Run the automated checks; their results are the first evidence:
   - `python3 design/lint.py` and `python3 design/lint.py --self-test`.
   - After changes to `desktop/` or `design/checks/`, `bun run design:regress`.
   - After changes to `apple/`, the Swift gate in AGENTS.md "Gates".

## Three key flows

Static screenshots hide these most easily. A full review walks all three; a partial review walks the ones it touches:

1. **Mac: write half a sentence, select a few characters, scroll up → switch to the terminal and press 2 → switch back** (flows.md §5). The draft, the selection and the reading position are all still there; 0 answer requests are sent; the PTY receives 1 character.
2. **iPad: open a request → narrow to split view → attach and detach a hardware keyboard** (flows.md §12). The selected session, the surface, the draft and the selection stay the same throughout, and keys still follow the focus.
3. **iPhone: from an old notification, open a permission request already denied on the Mac** (flows.md §2). You see 1 receipt, "Denied · Mac · time", no card and 0 requests; going back, the list is where you left it.

When you verify with sample data or the mock hub, record the states and actions, and name the data source in the evidence.

## Hard rules

Check every row of the hard-rule table (H1–H20) in `design/verification.md`; the table says how to check each one, and for what the lint covers, `python3 design/lint.py` is the evidence. Pay extra attention to these:

- **H1 skeleton**: home page, hierarchy, device labels, status dots. Screenshots are enough evidence.
- **H2 ownership**: the evidence must be an **action record**: what was sent, to which device and session, how many times, and where the receipt came from. Cover at least sessions with the same name, a late reply, and both ends answering at once.
- **H3 key handling**: try the flows.md "Key handling" table cell by cell, recording for each what you pressed, where the focus was and what was sent, how many times.
- **H4 context**: before and after switching surfaces, changing width and attaching or detaching a keyboard, compare the session, surface, draft, selection and reading position item by item.
- **H5–H6**: lint results; whether each new animation has its row in motion.md with the right frequency, no ease-in, and 0 ms on high-frequency paths.
- **H7 hit areas**, **H8 contrast**: measure each hand-drawn control, in light, dark and Increase Contrast.
- **H9 copy**: explanatory text, toasts, exclamation marks, emoji, one action named differently in different places.
- **H10 truncation**: the sidebar, titles, the device strip and permission commands with `worst.json`.
- **H11 system settings**: Reduce Motion, Reduce Transparency, Increase Contrast, the largest text size, VoiceOver.
- **H12 mostly black, white and grey**: the lint and the computed-color check.
- Also look for: extra buttons or levels; mobile drawing its own control where a system component would do; **whether desktop and mobile each get interaction and layout that fit them**. One client missing its design, or simply scaled from the other, is "needs changes" right away.

H2–H4 with screenshots but no action record are "unverified". H7, H8 and H11 need device or simulator evidence; write "unverified" for whatever isn't covered.

## Conclusions and severity

Each item gets one of four conclusions: **pass / needs changes / unverified / not in scope this time**.

- **Needs changes**: wrong session, duplicate execution, lost input, an authorization scope that can't be seen in full, a changed skeleton, a failed hard rule, desktop or mobile missing its design (including one client scaled from the other).
- **Suggestion**: layout, copy and consistency issues that don't affect correctness.
- Guarding against inputs that can't happen, and personal taste, are not problems.

## Output

1. At the top: the scope (partial or full), the affected components and flows, and the automated check results.
2. Each problem in the review record format from verification.md: conclusion · device / input · component, then sample, steps, expected (cite the clause), actual, evidence.
3. A table with the conclusion for each of H1–H20 and each of the three flows.
4. "Spec problems": clauses that are missing or contradict each other, for the maintainer to confirm.

Acceptance screenshots and candidate screenshots for open questions stay in a local temporary directory and go with the review report, never into the repository. The evidence column gives the paths of screenshots and action records.

A review changes no spec. Once the maintainer confirms a finding, record it through "Handling design corrections" or "New decisions and open questions" in the workbench-ui skill.
