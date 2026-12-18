# Coding conventions

This document is the rulebook for writing Cove code: how code is split, what must not be hard-coded, how to defend, and how to write tests and CI.

- Directories and module boundaries are in [development.md](development.md).
- The database is in [database.md](database.md).
- ABP's own rules are in [abp/AGENTS.md](../../abp/AGENTS.md).
- The language of docs, comments, identifiers and messages is set in [AGENTS.md](../../AGENTS.md#docs-language-and-commits).

Rules that can be checked automatically carry their rule number in parentheses; the full checklist, thresholds and exception syntax are in [checks.md](checks.md).

## 1. Structure: high cohesion, low coupling

- **Split by responsibility and layer**:
  - one directory does one thing.
  - dependencies only go downward; never loop back.
  - backend layering and the no-cross-reference rules are in [development.md](development.md#hard-module-boundary-rules), checked by `check:code` (C2).
- **No overly long files**:
  - source files do not exceed 500 lines, test files do not exceed 800 (C1).
  - when nearing the limit, split by responsibility rather than cramming.
  - generated code does not count, and its file header is marked "generated".
- **Extension points use interfaces**. Where a second implementation is expected, define the interface first and have callers know only the interface: storage; connection method (address list, tunnels later); clock and ids; platform (Bun, Electron, browser); notification channel; scheduled task triggers; backup destinations.
- **Do not pile up interfaces in advance**:
  - where there is only one implementation and no second is visible, write it directly without an interface.
  - exception: clocks, random numbers and I/O injected for tests still go through interfaces.
- **Separate logic and I/O**: write business rules as pure functions or state machines, with time, random numbers and ids passed in from outside (see [AGENTS.md](../../AGENTS.md)).
- **Write duplicated logic in one place**. Logic both clients need:
  - put what can go in the hub in the hub, for example scheduled tasks' "next three times" is computed by the hub;
  - what cannot go in the hub is written as a language-neutral use case run by both clients.

## 2. No special-cases: make it a capability

- **Never branch on names or versions**:
  - do not write `if` on agent name, agent version, model name or OS version.
  - differences between agents have only two homes:
    - ABP capabilities (capability cards);
    - inside the adapter (`abp/adapters/<agent>/`).
  - Cove code looks only at capabilities.
- **Model and agent differences are data**:
  - the model list and the options each supports are reported by the agent or kept in a capability table.
  - never hard-code "only a certain model has a certain option" in the UI or hub.
- **Special-cases that truly cannot be avoided**:
  - centralize them in one place;
  - state clearly why and when they can be deleted;
  - tag the line with `check-code: allow-agent-name <reason>`.
  - anywhere else comparing on agent or model names is an error reported by `check:code` (C3).

## 3. Shared values are defined once

- **Constants are defined once**. Values shared across the repository are constants, defined in one place and referenced elsewhere; no magic numbers. Such values include: limits (attachment size, attachments per message); durations (pairing code validity, hook hold time); ports and paths; error names, event names, operation names.
- **Where they live**:
  - **Backend-internal**: `backend/src/shared/constants.ts`, from which hub, node and cli all take them.
  - **Also needed by clients**: exported with the `ops/` schemas (defaults and limits written into the schema), read by the desktop and phone from generated artifacts rather than written a second time.
  - **Changeable in domain settings** (such as the attachment limit): the constant is only the default, and at runtime the hub's domain settings are read (see [deployment.md](deployment.md#hub-configuration)).
- **Design variables and copy**: still generated from the design variables file and the string tables; neither client hand-writes colors, font sizes or UI text.

## 4. Errors, defense, performance and network security

- **Validate only at boundaries**: network input, cross-process messages, user input and files being read are parsed once with zod; parsed values are trusted by type internally: no checking for null at every layer, no `try/catch` everywhere, no swallowing errors.
- **Bad input returns an error result**:
  - return fixed error names, do not throw.
  - unexpected errors propagate up, and are logged and converted to error names at the entry point.
- **Never drop a Promise**: promises not awaited in event callbacks, timers or signal handlers are handed to `runDetached` (`backend/src/shared/detached.ts`), and failures are recorded; do not write `void promise`.
- **Performance**:
  - hot paths do not query the database in a loop and do not do O(n²). Hot paths include: event streams, terminal output, session lists, conversation loading.
  - database writes are batched.
  - lists and history are always paginated.
  - large content is streamed, not read into memory whole.
  - the desktop uses narrow selectors and virtual lists for long lists.
- **Network security**:
  - **Connections**: TLS only, verified by public key fingerprint (see [deployment.md](deployment.md)).
  - **Authorization**:
    - done uniformly in the hub's operation layer, one permission per operation;
    - the entry layer does not decide permissions itself.
  - **Credentials and tokens**:
    - store hashes only;
    - compare in constant time;
    - never in logs or URL query strings.
  - **HTTP entry points**:
    - limit request body size and set timeouts;
    - parameters such as attachment `ref` and worktree paths must be protected against path traversal.
  - **Starting processes**: use argument arrays, never string-built shell commands.
  - **Local sockets and key files**: permission 600.
  - **Dependencies**: runtime dependencies are added as needed. First check whether Bun's built-in capabilities suffice; new packages must be maintained, have few dependencies, and be bundlable into a single file under Bun, and adding one records a line in [decisions.md](../decisions.md) on why and what was given up. When removing a dependency, remove its entry from `scripts/allowed-deps.json` if it no longer matches any package in that manifest and category. The backend thinks one step further than the desktop: the node runs on every device and can reach agents' credentials and code, so every package and its dependencies run under that privilege.
- **Programs on the user's device**: Cove counts only on its base software: the agents it runs (Claude Code, Codex, Antigravity), the terminal manager (herdr-core, `hc`) and a web browser. Never assume any other program is installed, git included (nor ripgrep, Python or package-manager tools), and never assume a folder is a git repository. General features (listing, searching and finding files, opening a link) work from the file system and Bun alone. A feature that exists only because of another program (worktrees; git's change marks and diffs) may run it when it is there; when it is missing, that feature is not offered or answers a fixed error name, and nothing else stops working. Making another program a base requirement is a decision with its row in [decisions.md](../decisions.md).

## 5. Tests and CI

- **Tests**:
  - no network, no real agents, no real clock, see [AGENTS.md](../../AGENTS.md).
  - wait for things to happen rather than waiting a fixed duration:
    - advance time with an injected fake clock;
    - wait for events, conditions or promises for asynchronous results.
- **Do not wait or trigger with fixed durations**:
  - do not write these in tests or CI: `sleep`, `setTimeout`, `setInterval`, `Bun.sleep`, `Task.sleep`, `waitForTimeout`, `wait_for_timeout` (C4); tests also do not read real clocks such as `Date.now()`.
  - CI environments differ in speed, and results patched together by "wait a few seconds" are inconsistent when run more.
  - when waiting is truly necessary, use "wait for some condition, at most this long": the maximum is only a safety net, not a trigger.
  - for the few exceptions, tag the line with `check-code: allow-wait <reason>`.
- **Flaky tests must be fixed**:
  - find and fix the root cause; do not skip, disable or add automatic retries.
  - verify repeatedly under load that is likely to trigger the problem. Only when measurements show a case genuinely needs longer may the safety-net limit be adjusted based on measurement, with the basis documented next to the case. Backend integration cases use Bun's 5-second limit by default, and a case that truly needs otherwise uses only `INTEGRATION_TIMEOUT_MS` from `backend/test/support/timeouts.ts`.
- **Database tests**: use PGlite or real Postgres, with an independent database or schema per test, without depending on execution order (see [development.md](development.md#local-development-and-database-testing-strategy)).

## 6. Per-client notes

- **Backend**:
  - cross-process messages use zod schemas with `snake_case` fields;
  - logs are one JSON object per line with the session id and request id, and never print tokens or message bodies.
- **Desktop (`desktop/`)**:
  - the renderer does not touch Electron or Node directly; it goes through whitelisted interfaces exposed by preload to the platform layer; the platform layer's browser implementation is used only for development previews and tests.
  - hub connections and client credentials are in the main process (see [overview.md](overview.md#client-structure-and-shared-code)), and the renderer cannot obtain tokens.
  - the main process's security baseline: validate IPC input with zod; allow external links only for `https:`, `http:` and `mailto:`; configure CSP for packaged pages; allow page navigation and new windows only to its own pages.
  - split directories by feature.
  - wrap Base UI with in-house components for common controls; business code does not restyle the originals directly.
  - state lives in domain-scoped stores.
  - copy goes through `t()`; colors and font sizes use only design variables, checked by the design lint.
- **Phone (`apple/`)**:
  - logic lives in `CoveKit`; views only display.
  - use strict Swift 6 concurrency and Observation.
  - change copy in [the shared string tables](../../design/foundations.md#languages) and run `python3 scripts/gen-strings.py` to generate resources for both clients.
