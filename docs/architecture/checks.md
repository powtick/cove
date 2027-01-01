# Automated checks

This document is the single checklist of Cove's automated checks: what each rule checks, which tool it uses, the threshold, how exceptions are marked, and when it is wired in.

- The reasoning behind the rules is in [conventions.md](conventions.md);
- `bun run lint:design` runs the [design static checks](../../design/verification.md#automated-checks), and `python3 design/lint.py --self-test` runs positive and negative samples. H8's [combination list](../../design/checks/contrast.py) covers the sidebar and module pages in light and dark mode in their normal, hover and selected states, the pressed state of phone task rows, file names, Git letters, added/removed line numbers, and conversation, cards, resource bars and terminals. Following the [color rules](../../design/foundations.md#colors), background, translucent overlays and foreground are composited in turn in sRGB space, and contrast is computed from the relative luminance of the final pixels. Body text is at least 4.5:1, and secondary text inside a colored row must still reach this threshold after switching to `text2`. Large text and icons are at least 3:1. System materials and increased contrast still need real-device measurement.
- H9 checks exclamation marks and emoji in Chinese and English copy, and H18 checks colloquial Chinese. The English keys and Chinese translations in `design/strings/apple.json`, and the `en` and `zh` copy of named entries, are also checked per language. Shared copy referenced by `from` is checked only once in the source tables `en.json` and `zh.json`.
- H20 checks Swift `Text`, `Label`, `Button`, `String(localized:)`, `NSLocalizedString`, `navigationTitle` and `accessibilityLabel`. A literal lookup key not registered in `design/strings/apple.json` is an error. Interpolations are matched as `%@`, and `%lld` in the table may also correspond to an interpolation. Comments, `verbatim:`, dynamic expressions and literal-display entries in the [exclusion table](../../design/checks/swift_strings.py) are skipped. It only checks registrations from code, not unused keys in reverse.
- ABP's own checks are in [abp/AGENTS.md](../../abp/AGENTS.md), and the rules here never touch `abp/`.

## 1. Where they run

- **Full gate** `bun run check`: run before pushing and in CI; the command list is in [development.md](development.md#common-gate-commands).
- **Before commit** (`.githooks/pre-commit`): only fast checks taking a few seconds, not tests or self-tests.
- **Self-test**: every check script takes `--self-test` and verifies the rule itself with positive and negative examples; CI runs the self-tests first, then the checks.
- **Exceptions**: annotate only the line where the problem occurs and state the reason. Annotations for script checks are written as `check-code: allow-<name> <reason>`; the name must be registered and the reason non-empty, otherwise the annotation does not count and a separate C0 is reported.
- **Baseline**: when a new rule is wired in, existing hits are recorded in `scripts/check-code-baseline.json` (rule → file → count), and may only decrease: more hits are still an error, and fewer is also an error with a hint to lower the baseline.
- **Scanning another branch**: `python3 scripts/check-code.py --root <directory>` checks another code tree read-only and does not read the baseline.

### GitHub Actions jobs

The [CI workflow](../../.github/workflows/ci.yml) runs on pushes to `main` or `fix/ci-*` and on pull requests. `docs` and `boundary` always run; the rest run based on the `changes` result. When a new branch is first pushed and the comparison baseline cannot be determined, and for CI verification branches pushed to `fix/ci-*`, all jobs run. CI and release workflows pin each external action to a full commit SHA, record its version in a comment and set a timeout for every job. Changes to [release.yml](../../.github/workflows/release.yml) or `THIRD_PARTY_NOTICES.md` select the backend job, which runs the offline workflow and packaging tests.

| Job | What it checks | What the local gate doesn't cover |
|---|---|---|
| `changes` | Selects jobs by changed path | Real GitHub events and commit ranges. Local tests run the path filter on large synthetic diffs. |
| `docs` | Static checks, self-tests and per-commit doc checks on PRs and CI verification branches. D2 checks documented Bun scripts against the root `package.json` or the package selected by `--cwd`. | The commit-range check requires running `python3 scripts/check-docs.py --git-range main..HEAD` separately |
| `boundary` | ABP independence, code rules (including C13), generated artifacts and their self-tests. Actually executes artifact verification with Bun and locked dependencies | `bun run check` does not run check-script self-tests |
| `design` | Design lint and self-tests, tokens up to date | Self-tests must be run separately. After changing `desktop/` or `design/checks/`, also run `bun run design:regress` |
| `backend` | Biome, pure-logic checks and self-tests, type checking, backend, desktop and simulated-hub tests. The PostgreSQL step sets `COVE_TEST_DATABASE_URL` for its isolated PostgreSQL 18 service and reruns the backend tests | The default gate uses PGlite, not real Postgres, and does not run script self-tests |
| `desktop` | Builds the Electron main process, preload and renderer | The Electron build is not in the root gate |
| `abp` | ABP lint, package rules, types, tests, build, Schema and Swift artifacts | The root gate does not include ABP's independent gate |
| `abp-node` | Imports Bun build artifacts on Node 26 and verifies the echo agent and SQLite storage | Requires running ABP's Node checks separately |
| `abp-swift` | Format-checks, compiles and tests AgentBridgeKit in a Linux Swift container, treating warnings as errors | macOS does not check the Linux SDK |
| `covekit` | Format-checks, compiles and tests CoveKit in the same kind of Linux container, treating warnings as errors. The SwiftUI app is only format-checked | Local C13 checks localization APIs and Observation imports; the full Linux SDK check still relies on this. Neither side's Swift package tests compile the iOS app. Foundation parses Markdown on Apple platforms only, so the shared Markdown cases for paths in plain text (`MarkdownPaths`) run only in `swift test` on a Mac |

## 2. Biome (overrides in `biome.jsonc`)

Cove's added Biome rules all live in overrides and govern only `backend/`, `desktop/`, `scripts/` and these `package.json` files; `abp/` follows its own rules.

- `files.includes` uses `!!abp/**/dist/**/*` to exclude ABP build artifacts. When only directories are ignored, Biome still reads artifacts along imports, making Promise check results differ before and after a build. TypeScript continues to resolve packages by the `source` condition.
- `bun run lint` runs twice:
  - `biome ci` checks the whole repository;
  - `biome ci --error-on-warnings backend desktop scripts`: warns in recommended rules also block in Cove code (`info` does not; see "To add later" below).
- Cove's rules use only `error` or `off`. `info` that only reports without blocking must be registered with a reason in `scripts/check-biome.py` (L2).
- Exception: `// biome-ignore lint/<group>/<rule>: <reason>`.

| Class | Rule and threshold | Scope |
|---|---|---|
| Types | `noExplicitAny`, `noTsIgnore`, `noImplicitAnyLet`, `noEvolvingTypes` | All |
| Types | `noNonNullAssertion` | Source (excluding tests) |
| Types | `noUnsafeTypeAssertion`: parse boundaries with zod, no `as` | Blocks in `backend/src`; `desktop/src` only reports (info) for now, and blocks once the desktop's sample data is replaced with schemas |
| Naming | `useFilenamingConvention`: `.ts` in kebab-case or camelCase; renderer `.tsx` in PascalCase (except `main.tsx`) | All |
| Naming | `useNamingConvention`: object and type fields allow `snake_case` (wire fields), constants allow `CONSTANT_CASE` | All |
| Complexity | Cognitive complexity 20, function length 80 lines (`.tsx` 120, blank lines excluded), nesting depth 4, 5 parameters | Source |
| Dead code | `noUnusedImports`, `noUnusedVariables`, `noUnusedFunctionParameters`, `noUnusedPrivateClassMembers`, `noUnreachable` | All |
| Dependencies | `noDuplicateDependencies`; `noUndeclaredDependencies` (`backend/`); `noImportCycles` | All |
| Config | `noProcessEnv`: environment variables are read only in the config module | Except config modules (backend `src/shared/env.ts`, desktop `src/main/config.ts`) |
| Output | `noConsole`: output goes through the logging or command-line output module | Except the logging and command-line output modules (backend `src/shared/log.ts`, `src/cli/output.ts`, desktop `src/main/log.ts`) and `scripts/` |
| Errors | `noEmptyBlockStatements` (no empty `catch`), `noUselessCatch` | All |
| Async | `noFloatingPromises`, `noMisusedPromises` | All |
| Network | Do not call `fetch` directly; use the platform's HTTP wrapper (timeouts, cancellation) | Source, except the platform's HTTP wrappers (backend `src/platform/http.ts`, desktop `src/main/net.ts`) |
| Components | Renderer `.tsx` handles display only: no `fetch`, `WebSocket`, `EventSource`, `localStorage`, `sessionStorage`; no `node:*`, `@agent-bridge/*`, `@design/fixtures/*` (`dev/` may import samples) | `desktop/src/renderer/src` |
| Components | The renderer does not import `electron`; Base UI is imported only in `ui/` | `desktop/src/renderer` |
| Tests | `noFocusedTests`, `noSkippedTests`, `useExpect` (Biome doesn't recognize `bun:test`, enabled by path) | Test files |

`bun run check:biome` (`scripts/check-biome.py`) verifies the configuration itself:

- **L1**: every override lands only in the places above, does not start with `**/`, and does not touch `abp/`;
- **L2**: only `error` or `off` is used, and `info` is registered first;
- the self-test puts positive and negative examples in a temporary directory, runs real Biome, and checks the reported rules file by file; the same batch of bad code put in `abp/` gives the same result with or without overrides.

## 3. Script checks

Generated outputs registered in `scripts/generated.json` are product code for every C rule but C1. A generator entry may list some of its outputs under `vendored`: third-party bundles copied verbatim (today only the iPhone's `apple/App/FilePage/mermaid.js`), which skip C6 and C9 as well, since their comments and `void 0` are the upstream's minified code and C9's line scan can't finish on a multi-megabyte line. `check-generated.py` (G1) requires every `vendored` path to be one of the entry's own files.

The iPhone file renderer bundles the desktop HTML renderer, its resource reader and the limits in `design/fixtures/file-kinds.js`. Run `bun scripts/gen-file-page.ts` after changing those sources. The generated-file check compares the committed bundle against a fresh build.

| Number | What it checks | Exceptions |
|---|---|---|
| C0 | Exception annotation names are registered and carry reasons; the baseline only decreases | None |
| C1 | Product code (`backend/`, `desktop/`, `apple/`) source files do not exceed 500 lines, test files do not exceed 800 | Generated artifacts registered in `scripts/generated.json` |
| C2 | Backend layers reference only downward; Bun-specific interfaces live only in `platform/` | None |
| C3 | No special-casing on agent name (including display name), model name or hard-coded version: comparisons, `case`, prefixes and suffixes, array or set membership, regex matches and version comparison functions all count; dictionaries keyed by name for data (icons, display names) do not | End-of-line `check-code: allow-agent-name <reason>` |
| C4 | Tests, `design/checks/` and Python tests, CI and git hooks do not wait or trigger by fixed duration (including `setInterval`); tests do not read real clocks (`Date.now`, argument-less `new Date()`, `performance.now`, Swift's argument-less `Date()`), using injected fake clocks | End-of-line `check-code: allow-wait <reason>` (only the place in `design/checks/` waiting for the dev server to respond, and the iOS timeline test that a view holds still for half a second, remain) |
| C5 | Do not bypass type checking: no `@ts-nocheck`, `as unknown as`, `JSON.parse(...) as` (use zod); source has no `@ts-expect-error`; `biome-ignore` reasons are at least 4 characters and no `biome-ignore-all`; Swift `@unchecked Sendable` carries a comment reason | `@ts-expect-error` in tests has a reason |
| C6 | To-dos in product code are written only as `TODO(<scope>): <what to do>` (scope is a milestone or module, such as `m1`); no to-dos without scope and no FIXME, HACK or XXX | None |
| C7 | Register dependencies from the root, backend and desktop `package.json` files, `apple/Package.swift` and `apple/project.yml` in `scripts/allowed-deps.json`. Each entry must match a dependency in its own manifest. For npm, runtime entries cover dependencies, optional dependencies and peer dependencies. Development entries cover dev dependencies. A scope wildcard must match at least one package in the same category. Remove entries when their manifest or last matching dependency goes away. Record new dependencies in [decisions.md](../decisions.md) before adding them. | None |
| C8 | Config is read only in config modules: TS `import.meta.env`, `Bun.env`; Swift `ProcessInfo` environment variables, `UserDefaults`, `@AppStorage`; config modules are registered in `CONFIG_MODULES` of `scripts/check-code.py` (`process.env` is checked by Biome) | Tests |
| C9 | TS does not discard a Promise with `void <expression>`; hand it to `runDetached` (type-position `void` does not count); Biome's `noFloatingPromises` does not cover `void` | None |
| C14 | The hub's SQL names its columns: no `select *` in any form (`distinct`, over several lines), `<table>.*` or `returning *`. A migration may [add a column while a hub runs](database.md#4-migrations-on-upgrade), and a cached statement whose columns change fails inside a transaction | None |
| G1–G4 | Generated artifacts (`check:generated`): each entry in the `scripts/generated.json` registry states the source, generate and verify commands (argument arrays) and outputs (a trailing `/` means a directory, covering all files inside); the first 5 lines of an output carry `@generated` (JSON in `$comment`, String Catalog in the first entry's `comment`, checking the first 10 lines); the verify command passes (not stale); everything marked `@generated` in product code is registered; an entry's `vendored` list names only its own files | None |
| P1–P6 | Pure-logic modules (`check:purity`, `scripts/check-purity.ts` reads code with `Bun.Transpiler`): files registered in `scripts/pure-modules.json` reference only registered pure files, explicitly registered static text resources (`.txt` and `.ps1`) and allowed packages (`zod`, `@agent-bridge/*`, `@cove/backend/release`), and do not read clocks, take random numbers, do I/O, or use timers and `console`; directories not yet created are skipped. For example, project paths use the device platform and home supplied by the caller. The node handles filesystem access | None: move out of pure modules if I/O is needed, or pass it in from outside |
| D1–D5 | Doc links and paths, commands, versions (including PostgreSQL, Node), code-doc correspondence, line counts and stale items (`check:docs`); on PRs judged per commit using that commit's `docs/map.json` | That commit's message says `docs: no update needed` |
| — | ABP one-way independence and package-name imports (`check:boundary`) | None |
| — | Operation table (the `ops/` under `backend/test/`, run with `bun run test`): formats of operation names and error names; every operation's errors registered, no duplicates of common errors; Cove error names do not collide with ABP; paginated operations take `after` and `limit` and return `items` and `next`; subscribable lists return `cursor`; every ABP method has a gateway policy; the operations, ABP methods, topics, notifications, HTTP entry points and node messages listed in [api.md](api.md) match the code item by item, and operations also have callers, pagination, milestone, errors and scope checked | None |
| tsc | The backend additionally enables `noUnusedParameters` (`backend/tsconfig.json`); `strict`, `noUncheckedIndexedAccess`, `noUnusedLocals` etc. come from the shared `tsconfig.base.json` | Prefix parameter names with `_` |

Provider and model CLI argument parsing and filtering the launch environment by agent configuration are covered by P1–P6. Reading standard input and writing launch files are done by the caller.

## 4. Swift (`apple/`)

Gate: `swift test` and `swift format lint --strict -r App Sources Tests Package.swift NotificationService` under `apple/`; CI's `covekit` job runs the same format check plus CoveKit's compile and tests in a Linux container. For iOS view and gesture changes, also generate `Cove.xcodeproj` in `apple/` with `xcodegen generate` and run `CoveAppTests` and `CoveUITests` on a single unpaired iOS Simulator (`xcodebuild test -project Cove.xcodeproj -scheme Cove -destination "platform=iOS Simulator,id=$UDID" -parallel-testing-enabled NO -only-testing:CoveAppTests -only-testing:CoveUITests`), then shut the simulator down (`xcrun simctl shutdown $UDID`).

| Rule | Tool | Exceptions |
|---|---|---|
| No force unwrapping (`!`), no `try!`, no implicitly unwrapped optionals (`T!`); use `guard` where early return works | `apple/.swift-format`: `NeverForceUnwrap`, `NeverUseForceTry`, `NeverUseImplicitlyUnwrappedOptionals`, `UseEarlyExits` | Tests use `#require` instead of `!` |
| Swift file names are PascalCase; extensions are written as `Type+Purpose.swift` | `check:code` C10 | None |
| The view layer (`apple/App`) handles display only: no `import AgentBridgeKit`, no `URLSession`, `FileManager` or keychain (`SecItem*`), which belong in CoveKit; `UserDefaults` is covered by C8 | `check:code` C11 | None |
| No output via `print`, `debugPrint`, `dump` or `NSLog`; use os `Logger` | `check:code` C12 | Tests |
| CoveKit sources and tests use `NSLocalizedString`, not `String`, `AttributedString` constructors with `localized:` (including inferred `.init`) or `LocalizedStringResource`; files using `@Observable`, `@ObservationIgnored` or `withObservationTracking` explicitly `import Observation`. The SwiftUI app is exempt | `check:code` C13 (runs with the local `bun run check`) | None |

## 5. To add later

| What | When | How |
|---|---|---|
| Unused exports, files and dependencies (knip) | Not scheduled | Check Cove code only; C7 already rejects allowlist entries no manifest uses |
| Contract tests over real dispatch | When the simulated hub and hub skeleton can start | Cases in `backend/test/`'s `contract/` run against each target; each operation has at least one success and one bad-input case, and CI checks each operation has cases |
| UI and operations consistent when two agents report the same capabilities | Not scheduled | Shared use cases, plus special-cases C3 cannot catch |
| Type assertions in `desktop/` | After the desktop's sample data is replaced with real schemas | Change `noUnsafeTypeAssertion` from info to blocking |
| Compile and test the SwiftUI app | When CI has a macOS environment | Currently only format checking |
