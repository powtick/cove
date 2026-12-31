# Use case data shared by both ends (`design/usecases/`)

The desktop (TypeScript, `desktop/`) and the mobile end (Swift, `apple/Sources/CoveKit/`) each implement the same set of pure logic rules, and their tests **read the JSON cases in this directory together** (input → expected output), keeping grouping, ordering, status dots, rule wording, resource color tiers, device card states and attachment routing identical on both ends.

| File | Rules covered | Spec / contract |
|---|---|---|
| [session-list.json](session-list.json) | Domains kept apart in one list, repository → worktree → session grouping, empty worktrees, `opened_at` / `archived_at` ordering, a folded row's lead | `design/components.md §1, §3`, `backend/src/ops/types/session.ts` |
| [session-rows.json](session-rows.json) | The list's rows: the last 5 and “N more”, sessions under the one that sent them out, the ones in topics, one repository alone, the marks of folded rows, device order across domains | `design/components.md §1, §3`, `design/fixtures/nav-rows.js` |
| [session-status.json](session-status.json) | ABP `SessionState` + `seen_at` against `last_activity_at` + offline / unreachable → status dot style and urgency | `design/components.md §1, §7`, `abp/packages/protocol` |
| [schedule-text.json](schedule-text.json) | `Rule` (6 kinds of rule + common cron phrasing + time zone omitted when the same) → Chinese and English details and the short list-row label | `design/modules.md §2`, `backend/src/ops/types/task.ts` |
| [resources.json](resources.json) | The three resource color tiers (`<70` green, `70–89` amber, `≥90` red), the CPU multi-core average and the domain dot (CPU excluded) | `design/modules.md §4`, `backend/src/shared/constants.ts` |
| [device-card.json](device-card.json) | Physical devices expanded by role (hub / node / client), online / offline / unreachable, update state, agent icons and available actions | `design/modules.md §4`, `backend/src/ops/types/device.ts` |
| [topic-order.json](topic-order.json) | Mixed-domain topic order before and after a drag, including hidden and offline slots | `design/components.md §1`, `design/topics.md §2, §8` |
| [topics.json](topics.json) | A topic's dispatch tree, which closed sessions stay in it, the mark and the number on the topic's row | `design/topics.md §1, §2`, `docs/architecture/topics.md` |
| [inbox.json](inbox.json) | The inbox page: which tab an entry is under, the groups and counts, an entry just moved while it can be undone, the number on the icon | `design/inbox.md`, `docs/architecture/inbox.md` |
| [domain-name.json](domain-name.json) | A domain name's longest width, and the character and tint shown when the domain has no logo | `design/modules.md §4`, `backend/src/ops/domain-name.ts` |
| [attachments.json](attachments.json) | MIME + size + the `input.attachments@1` parameters + “Send as file” → ABP `image` / `attachment` or the client's refusal reason | `docs/architecture/api.md §1.6`, `abp/DECISIONS.md D105` |

## Constraints

- Input objects keep the `snake_case` field names of `@cove/backend/ops` and `@agent-bridge/protocol`, so both the TS and Swift tests can deserialize them directly.
- All times are fixed ISO 8601 strings and don't depend on the current clock.
- `tools/mock-hub/test/usecases.test.ts` schema-checks every JSON and verifies it against the reference implementation (`schedule-text.json` against the desktop's own functions in `desktop/test/schedule.test.ts`), run automatically with `bun run check`.
