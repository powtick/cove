# Working in this repository

Rules for everyone who changes Cove, people and coding agents alike. This page is the map: each rule has one source, linked below, and the source wins. `CLAUDE.md` only imports this file.

## What Cove is

A personal workbench for coding agents: a **hub** per domain stores everything, a **node** on each Mac or Linux computer runs Claude Code, Codex and Antigravity in herdr-core terminals, and the desktop and iPhone apps talk only to the hub. Read [docs/product.md](docs/product.md) for scope and [docs/architecture/overview.md](docs/architecture/overview.md) for the architecture; [docs/README.md](docs/README.md) routes every other question.

## Layout and boundaries

| Path | What lives there |
|---|---|
| `backend/` | Bun + TypeScript: the single `cove` binary. `src/ops/` is the interface contract (zod), `src/hub/`, `src/node/`, `src/cli/`, `src/shared/`, `src/platform/` (the only place for Bun-specific APIs) |
| `desktop/` | Electron + React desktop client, connected to real hubs; its renderer also runs in a browser with sample data (`bun run desktop:dev`) |
| `apple/` | iOS app (SwiftUI, Swift 6 strict concurrency) and the `CoveKit` package |
| `abp/` | The Agent Bridge Protocol: an independent package with its own rules in [abp/AGENTS.md](abp/AGENTS.md) |
| `design/` | Design spec, tokens, UI strings, sample data, design lint and interaction regressions |
| `deploy/`, `tools/mock-hub/`, `scripts/` | Install scripts and service templates; the development hub; checks, generators and release scripts |

- **ABP is one-way independent.** Nothing in `abp/` (code, `tsconfig`, `package.json`, `Package.swift`, Markdown links) points outside `abp/` or mentions Cove. Cove consumes it only by package name: `backend/` and `desktop/` through `@agent-bridge/*` (workspace + `source` condition), `apple/` through the `../abp/swift/AgentBridgeKit` package, never by reaching into its files. Enforced by `bun run check:boundary`.
- **Inside the backend** `hub/` and `node/` never import each other, and dependencies only point down. The full layout, module boundaries and the version table are in [development.md](docs/architecture/development.md).
- **Generated files** are listed with their generators in `scripts/generated.json`: regenerate, never edit outputs by hand.

## Setup

Follow [README → Build from source](README.md#build-from-source): `bun install --frozen-lockfile`, then `git config core.hooksPath .githooks` for the fast pre-commit checks.

## Gates

Run `bun run format` after editing. While developing, run only the tests related to your change. Before pushing, run the gates once, on the commit you push (the tip of `main` for the maintainer, the tip of your pull-request branch otherwise), for everything it touches. CI runs only the jobs for the areas a change touches and does not run `bun run design:regress`, so run that one yourself.

| You changed | Run |
|---|---|
| Anything | `bun run check` (typecheck, tests, Biome, design lint, tokens, docs, ABP boundary, code conventions, generated files, pure modules; see [checks.md](docs/architecture/checks.md)) |
| `apple/` | In `apple/`: `swift format -i -r App Sources Tests Package.swift NotificationService`, then `swift test` and `swift format lint --strict -r App Sources Tests Package.swift NotificationService` |
| `abp/` | `bun run abp:check` |
| The desktop app or its regressions (`desktop/`, `design/checks/`) | `bun run design:regress` |

## Where each rule lives

| Topic | Source |
|---|---|
| Code: layering, capabilities instead of special cases, shared constants, validation at boundaries, errors and logs, security, tests | [conventions.md](docs/architecture/conventions.md) |
| Tables, transactions, migrations | [database.md](docs/architecture/database.md), [tables.md](docs/architecture/tables.md) |
| Every automated check and how to mark an exception | [checks.md](docs/architecture/checks.md) |
| Operations, errors and the wire contract | [operations.md](docs/architecture/operations.md), [api.md](docs/architecture/api.md) |
| Interface work on either client: the product skeleton, both clients, UI copy, the correction log (read it before touching the UI) | [design/README.md](design/README.md), skills `workbench-ui` and `workbench-ui-review` in `.claude/skills/` |
| Runtime dependencies | [conventions.md](docs/architecture/conventions.md) |

## Docs, language and commits

- **Docs change with the code.** When behavior, an interface or a version changes, update its document in the same commit. `docs/map.json` maps code directories to documents; if a mapped change truly needs no doc update, say `docs: no update needed` in the commit message. New decisions go to [docs/decisions.md](docs/decisions.md), progress and open questions to [docs/roadmap.md](docs/roadmap.md). Delete outdated text instead of keeping an "old way"; git history keeps it.
- **English.** Documentation, code comments, identifiers and messages of development tools are written in English. This is a convention enforced in review, not by a lint: Chinese stays where it is the content, such as UI copy in `design/strings/`, CJK test data or quoted agent output.
- **Commits.** `type(scope): summary` with an English summary, for example `feat(node): replay the outbox after reconnect`. One commit does one thing. Branch names are English. Pull requests follow [CONTRIBUTING.md](CONTRIBUTING.md).
