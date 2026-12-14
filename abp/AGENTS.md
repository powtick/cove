# Working in this repository

These rules apply to every agent and every contributor.

## ABP does the logic, the product does the I/O

- No package performs I/O: no processes, PTYs, sockets, HTTP, file reads or writes, timers or file watching. Inputs arrive as values (bytes, records, observations); outputs are returned values the product carries out.
- Time comes in as a parameter (`nowMs`, or the product's `Clock` in the driver). Nothing reads a clock or generates random values; ids and tokens come from the caller or are derived deterministically.
- `BridgeEngine` and `ClientEngine` are state machines: every method takes an input and returns outputs. Bad input becomes an output (an `error` notice, a JSON-RPC error), never an exception. Their boundaries use serializable data only: ids are strings, bytes are `Uint8Array`, everything else is JSON.
- The `Bridge` driver only calls interfaces the product implements (`Store`, `AgentFs`, `Terminals`, `Clients`, `AgentLinks`, `Clock`). `@agent-bridge/conformance` reads fixtures only through a `FixtureFs` the caller passes in.
- Storage is the product's: ABP defines the `Store` interface and its rules, and the packages hold no store for a database (only `MemoryStore`, in `conformance`). A product writes its own and checks it with the store suite; the dev tool's SQLite store (`tools/dev/src/store/`) is one.
- `bun run check:packages` checks what can be checked of this in package code (`packages/*/src`, `adapters/*/src`): no network, timers, `process`, `console`, `Date.now()`, `new Date()` without an argument, `Math.random()` or `crypto`, no Node or Bun module or API. An exception goes into its allow-list (`tools/package-check/rules.ts`) with the reason. The rest is held by design and review: if a change needs I/O, it belongs in the product, or behind one of those interfaces.
- Package code is plain ESM that runs on Node and in browsers: no Bun-specific APIs, no `node:` imports. Tests and `tools/` may use `node:fs` and Bun.

## Layering

Packages depend only downward:

```text
protocol ← term, wire, raw ← adapter ← client, bridge, adapters/* ← conformance
                          protocol, wire, bridge ← aggregator ← conformance
```

- `adapters/*` depend only on `protocol`, `term` and `adapter`; never on `bridge` or `client`.
- `aggregator` depends only on `protocol`, `wire` and `bridge` (its `Store` interface, timeline and page shaping, and the client front, output pump and catch-up both engines share) and imports no adapter; connecting to upstream bridges is the product's (`Upstreams`).
- `bridge` imports no concrete adapter; the product passes adapters in (`adapters: [...]`). `client` does not depend on `adapter`.
- Declare every workspace dependency in `package.json` and as a project reference in `tsconfig.build.json`. The build resolves workspace packages to their sources, so an import that is not referenced fails `bun run build`.
- `bun run check:packages` checks this layering, that every import is declared and that the two lists agree. A new package gets its place in `MAY_IMPORT` (`tools/package-check/rules.ts`).

## Dependencies

- Runtime: `zod` (schemas, validation, JSON Schema) and nothing else. Adding a runtime dependency needs an RFD.
- Development: `typescript`, `@types/bun` and `@biomejs/biome` (formatting and lint, pinned to an exact version). Keep it that way unless there is a strong reason.

## Schema first

- Wire types live in `@agent-bridge/protocol` (JSON-RPC and framing in `@agent-bridge/wire`). Types are zod schemas with inferred TypeScript types; they are the single source. Change the schema, then the spec text, then everything else, and run `bun run schema` and `bun run codegen` (the Swift types).
- Types that cross a language boundary (the wire, fixtures, bridge inputs and outputs, launch specs, hook configuration) use snake_case fields exactly as in JSON and are listed in the package's `*_SCHEMAS`. TypeScript-only types use camelCase.
- Every behavior visible to clients belongs to a capability card in `spec/capabilities/`. No card, no capability.

## Add, never remove

- Within a major version, only add fields, variants and methods. Never rename or remove them, never change their meaning.
- New fields are optional with a sensible default. Unknown fields are ignored (zod objects strip them). Enums are open (`openEnum`). Tagged unions keep unknown variants verbatim (`Unknown…Schema`); read them through `knownEvent` / `knownItemBody`.
- Until the first dated protocol version, the protocol and cards change directly. After it, a change to the wire or to what a capability means needs an RFD, and a semantically incompatible change creates `@2`.

## Tests are offline and deterministic

- No network, no real agents, no wall clock in tests.
- Adapter behavior is tested against recorded fixtures in `fixtures/`; client engines against `spec/client-cases/`.
- Before committing:

  ```sh
  bun run format            # writes: Biome's formatting and import order
  bun run lint              # Biome: formatting, import order, lint rules
  bun run check:packages    # package code: no I/O, clock, randomness or runtime APIs; the layering
  bun run typecheck
  bun test
  bun run build
  bun run schema --check
  bun run codegen --check
  bun run smoke:node        # after the build: the packages on Node (24 or newer)
  bun run test:node-sqlite  # after the build: the dev tool's SQLite store on node:sqlite
  ```

  CI runs every one of them (except `format`, which writes).

  When `swift/`, `schema/`, `spec/client-cases/` or `tools/codegen/` changed, also `bun run lint:swift` (swift format), `swift build -Xswiftc -warnings-as-errors` and `swift test -Xswiftc -warnings-as-errors` in `swift/AgentBridgeKit`.

## Sources and examples

- Do not copy or paraphrase code or documents from other projects. Name only the public standards needed for interoperability (JSON-RPC 2.0, JSON Schema, asciicast v2, OSC 7501, W3C Trace Context, ACP, MCP) and the agents being bridged.
- The product in examples is called Atrium.

## Agent-specific logic stays in adapters

- Clients, the bridge and the other SDK packages never branch on the agent name. If something differs between agents, it is either a capability or adapter-internal.
- An agent is one `defineAgent({...})` call in `adapters/<agent>/`. Adding one touches only `adapters/<agent>/` and `fixtures/<agent>/` (and new capability cards); needing to change anything else means the contract is missing something, which is handled separately.
- An installed agent version that is not in its adapter's `tested` list is upgraded by following [adapters/UPGRADING.md](adapters/UPGRADING.md).

## Commits

Conventional commits (`feat:`, `fix:`, `docs:`, `refactor:`, `test:`, `build:`, `ci:`, `chore:`), scope optional (`feat(term): …`).
