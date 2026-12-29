# Cove documentation

Every fact is written down in one place and linked from everywhere else. This page lists every Cove document in the repository and when to read it; the Agent Bridge Protocol under `abp/` keeps its own index in [abp/README.md](../abp/README.md).

## Where to start

| You want to | Read first | Then, as needed |
|---|---|---|
| Know what Cove is and what it deliberately does not do | [product.md](product.md) | [overview.md](architecture/overview.md) |
| Install a hub, add devices, get the apps | [README](../README.md#quick-start) | [deploy/README.md](../deploy/README.md), [deployment.md](architecture/deployment.md) |
| Set up a development environment and contribute | [README](../README.md#build-from-source), [AGENTS.md](../AGENTS.md) | [CONTRIBUTING.md](../CONTRIBUTING.md), [development.md](architecture/development.md) |
| Write code that fits | [conventions.md](architecture/conventions.md) | [checks.md](architecture/checks.md), [development.md](architecture/development.md) |
| Create or change tables, write transactions, add migrations | [database.md](architecture/database.md), [tables.md](architecture/tables.md) | [storage.md](architecture/storage.md) |
| Build or review interface work (desktop, iOS) | [design/README.md](../design/README.md) | the design files below, the `workbench-ui` and `workbench-ui-review` skills in `.claude/skills/` |
| Decide which process or channel something belongs to | [overview.md](architecture/overview.md), [boundary.md](architecture/boundary.md) | [storage.md](architecture/storage.md) |
| Work on session lifecycle, terminals, hooks, attachments, worktrees | [sessions.md](architecture/sessions.md) | [terminals.md](architecture/terminals.md), [events.md](../design/fixtures/events.md) |
| Work on the file browser | [files.md](architecture/files.md) | [operations.md](architecture/operations.md), [design/files.md](../design/files.md) |
| Work on model providers, agent install and login | [models.md](architecture/models.md) | [sessions.md](architecture/sessions.md), [storage.md](architecture/storage.md) |
| Add an operation, change authorization, define an error | [operations.md](architecture/operations.md) | [api.md](architecture/api.md), [extensions.md](architecture/extensions.md) |
| Look up an operation's parameters, results, events and errors | [api.md](architecture/api.md) | [boundary.md](architecture/boundary.md), [development.md](architecture/development.md) (mock hub) |
| Cut a release or sign the apps | [releasing.md](releasing.md) | [deployment.md](architecture/deployment.md) |
| Know why something is the way it is | [decisions.md](decisions.md) | [design correction log](../design/README.md#2-correction-log) |
| Know what is done, next and still open | [roadmap.md](roadmap.md) | — |
| Work on the Agent Bridge Protocol | [abp/README.md](../abp/README.md), [abp/AGENTS.md](../abp/AGENTS.md) | [abp/spec/](../abp/spec/README.md), [abp/DECISIONS.md](../abp/DECISIONS.md) |

## Repository root

| File | What it is |
|---|---|
| [README.md](../README.md) | What Cove is, quick start, build from source, security model |
| [AGENTS.md](../AGENTS.md) | The rules for contributors and their agents: layout, boundaries, gates, commits, where each rule lives |
| [CLAUDE.md](../CLAUDE.md) | Imports AGENTS.md for Claude Code |
| [CONTRIBUTING.md](../CONTRIBUTING.md) | How to propose and submit changes |
| [SECURITY.md](../SECURITY.md) | Reporting vulnerabilities, supported versions, security model |
| [CODE_OF_CONDUCT.md](../CODE_OF_CONDUCT.md) | Contributor Covenant 2.1 |
| [CHANGELOG.md](../CHANGELOG.md) | Changes per release |
| [LICENSE](../LICENSE), [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md), [TRADEMARK.md](../TRADEMARK.md) | MIT license, third-party licenses, use of names and logos |
| [.github/](../.github/PULL_REQUEST_TEMPLATE.md) | Pull request template, issue forms (`.github/ISSUE_TEMPLATE/`), CI and release workflows |
| [workbench-ui](../.claude/skills/workbench-ui/SKILL.md), [workbench-ui-review](../.claude/skills/workbench-ui-review/SKILL.md) | Agent skills for building and reviewing interface work |

## Product and architecture (`docs/`)

| Document | What it covers |
|---|---|
| [product.md](product.md) | Positioning, principles, MVP scope, what Cove does not do |
| [roadmap.md](roadmap.md) | What has shipped, what is next, what comes later, open questions |
| [decisions.md](decisions.md) | Product, design and architecture decisions in force, with reasons and rejected options |
| [releasing.md](releasing.md) | Maintainer guide: release workflow, signing secret, hub image, app signing and packaging |
| [architecture/overview.md](architecture/overview.md) | Domains, hubs, nodes and clients; core principles; one set of operations; client structure; where data lives |
| [architecture/boundary.md](architecture/boundary.md) | What each component owns, connections and channels, client caching and offline behavior, key sequences |
| [architecture/operations.md](architecture/operations.md) | The hub gateway, the operation table and naming, reliable delivery of writes, errors, version negotiation |
| [architecture/api.md](architecture/api.md) | Every operation: callers and permissions, shared types, parameters, results, errors, subscriptions, HTTP endpoints, node control protocol, exit codes |
| [architecture/sessions.md](architecture/sessions.md) | The node's session module: conversation, terminal, hooks, attachments, worktrees, close and resume |
| [architecture/terminals.md](architecture/terminals.md) | Terminal host interface, the herdr-core adapter, the node's terminal emulator, adopting hand-started agents |
| [architecture/files.md](architecture/files.md) | The file browser: scope, the `_cove/fs/*` protocol, git status |
| [architecture/models.md](architecture/models.md) | Subscriptions and agent install, third-party providers, key storage, launch assembly, switching mid-session |
| [architecture/agent-comms.md](architecture/agent-comms.md) | Agents working together: the CLI, delivery, queueing, idempotency and audit |
| [architecture/storage.md](architecture/storage.md) | Hosted store, node outbox, offline behavior, backups and restore |
| [architecture/push.md](architecture/push.md) | Push triggers, APNs encryption, notification handling |
| [architecture/deployment.md](architecture/deployment.md) | Processes, TLS and addresses, pairing, install and upgrade, building the apps, moving a hub, configuration |
| [architecture/extensions.md](architecture/extensions.md) | The hub's built-in modules and the IM channel |
| [architecture/plugins.md](architecture/plugins.md) | Plugins: running, libraries, tools for agents, operations |
| [architecture/plugin-protocol.md](architecture/plugin-protocol.md) | Writing a plugin: manifest, events, protocol, signing in |
| [architecture/schedules.md](architecture/schedules.md) | Scheduled tasks: model, scheduling, edge cases, operations |
| [architecture/topics.md](architecture/topics.md) | Topics: what is in one, another main session, operations, table |
| [architecture/inbox.md](architecture/inbox.md) | Inbox: what is in it, reading the sessions, operations, table |
| [architecture/development.md](architecture/development.md) | The version table, directory layout and module boundaries, local database, mock hub, common commands |
| [architecture/conventions.md](architecture/conventions.md) | Code conventions: layering, capabilities not special cases, shared constants, defense, performance, security, tests |
| [architecture/checks.md](architecture/checks.md) | Every automated check, its threshold and how to mark an exception |
| [architecture/database.md](architecture/database.md) | Table design, performance, transactions and locking, migrations during upgrades |
| [architecture/tables.md](architecture/tables.md) | Every hub table: columns, constraints, indexes, lock order |

## Design (`design/`)

| Document | What it covers |
|---|---|
| [design/README.md](../design/README.md) | Product skeleton, correction log, index of the design spec |
| [design/foundations.md](../design/foundations.md) | Brand, color, type, spacing, radius, materials, icons, copy, truncation, localization |
| [design/components.md](../design/components.md) | Every interface component: structure, states, input, SwiftUI mapping |
| [design/modules.md](../design/modules.md) | Navigation and modules: scheduled tasks, devices, settings, first launch and pairing |
| [design/files.md](../design/files.md) | The session's side panel (plan reader) and the file browser |
| [design/background.md](../design/background.md) | Subagents, background tasks, monitors and schedules inside a session |
| [design/flows.md](../design/flows.md) | Key ownership, actions and their protocol calls, cross-screen flows |
| [design/states.md](../design/states.md) | Errors, connection, loading, placeholders, dialogs, confirmations, menus |
| [design/motion.md](../design/motion.md) | What moves, for how long, and with reduced motion |
| [design/verification.md](../design/verification.md) | Hard rules, automated checks, sample data, delivery checklist |
| [design/fixtures/README.md](../design/fixtures/README.md), [events.md](../design/fixtures/events.md) | Sample data shared by both clients and the protocol event sequences |
| [design/usecases/README.md](../design/usecases/README.md) | Use cases (input → expected output) tested in both TypeScript and Swift |

## Elsewhere

| Document | What it covers |
|---|---|
| [deploy/README.md](../deploy/README.md) | Installing a hub, node services on macOS and Linux, the terminal manager |
| [backend/test/contract/README.md](../backend/test/contract/README.md) | Contract tests run against both the mock hub and the real hub |
| [abp/README.md](../abp/README.md) | The Agent Bridge Protocol: spec, packages, adapters, Swift client, its own rules and decisions; it indexes its own documents |

## Keeping the docs honest

`scripts/check-docs.py` checks links and anchors, commands, the version table, line limits and stale roadmap questions. `docs/map.json` maps code directories to the docs that must change with them. `scripts/check-abp-boundary.py` keeps `abp/` independent, and `scripts/check-code.py` and `scripts/check-biome.py` enforce the code conventions. All run in `bun run check`, in CI, and in the hooks under `.githooks/`; [checks.md](architecture/checks.md) lists them all.
