# Contributing

Read [AGENTS.md](AGENTS.md) first; its rules apply to human contributors too.

## Small changes

Bug fixes, tests, documentation and adapter work go straight to a pull request.

## Protocol changes

**Before the first dated protocol version** (while the only version is `draft`), the protocol, the rules in `spec/` and the capability cards change directly in pull requests. Describe the change in the pull request and update the types, the spec text and the cards together. Record the decision behind it in [DECISIONS.md](DECISIONS.md): a sentence or two, and what was set aside.

**After the first dated protocol version**, anything that changes what goes over the wire, what a capability means, or the rules in `spec/` needs an RFD (request for discussion) in [`spec/rfds/`](spec/rfds/) first:

1. Copy [`spec/rfds/_template.md`](spec/rfds/_template.md) to `spec/rfds/NNNN-short-title.md` with the next free number. Status **Draft**.
2. Open a pull request with the RFD alone. Discussion happens there.
3. When the design is agreed, the RFD moves to **Preview**: the implementation lands behind the `draft` protocol version, with types, capability cards, fixtures and tests.
4. When it ships in a dated protocol version, the RFD moves to **Completed** and the spec text is updated to match. A Completed RFD is not edited again except for its revision history; later changes need a new RFD.

An RFD can also be **Withdrawn** at any stage. RFDs are welcome before the first release too, for decisions worth writing down.

## Capability changes: cards and suites

Each capability has one card, `spec/capabilities/<id>@<major>.yaml`, and one set of cases in the conformance suites. The card holds the metadata (level, parameters, methods, errors, adapter requirements, which agents can offer it); the cases in [`packages/conformance/src/capabilities/`](packages/conformance/src/capabilities/) hold the behavior, and every adapter that declares the capability must pass them. This holds before and after the first release.

1. A new capability starts from [`spec/capabilities/_template.yaml`](spec/capabilities/_template.yaml) with `status: draft`, and gets a key in `packages/protocol/src/cards.ts`.
2. Fill in every field (see [`spec/capabilities/README.md`](spec/capabilities/README.md)), and write its cases: one per rule, each with the card and a one-line title. Cases that need a stimulus only a real agent gives depend on an optional `AgentScript` method and are skipped where it is missing.
3. Echo runs every case it can. Real agents run them through scripts driven by recorded fixtures (see [`spec/conformance.md`](spec/conformance.md)).
4. An adapter may declare the capability only when its cases pass on recordings of the agent.
5. Additive changes (new optional params, new optional events) bump `version` within the same major. Incompatible changes create a new card `<id>@<major+1>.yaml`; the previous major keeps working for one more protocol version.

## Adding an agent

Follow the checklist in [`adapters/README.md`](adapters/README.md#adding-an-agent).

## Swift

The types of the Swift package are generated from `schema/` (see [tools/codegen](tools/codegen/README.md#swift)): after changing the zod schemas, run `bun run schema` and `bun run codegen` and commit what they write. A change to `swift/`, `schema/`, `spec/client-cases/` or `tools/codegen/` also passes, in `swift/AgentBridgeKit`, with any Swift 6 toolchain:

```sh
swift format lint --strict --recursive Package.swift Sources Tests
swift build -Xswiftc -warnings-as-errors
swift test -Xswiftc -warnings-as-errors
```

CI runs them on Linux ([swift/README.md](swift/README.md)).

## Commits and pull requests

- Conventional commits: `type(scope): summary`, for example `feat(term): encode function keys`, `docs(spec): clarify capability narrowing`.
- One logical change per commit. Every check in AGENTS.md passes on every commit (lint, the package check, type checks, tests, the build, the schema check, the generated Swift check, the Node checks), and the Swift format check, build and tests when the change touches them. `bun run format` (and `bun run format:swift`) fix the formatting.
- Pull requests describe what changed and why, and link the RFD or card when there is one.
