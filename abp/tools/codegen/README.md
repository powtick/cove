# Codegen

The zod schemas in the packages are the single source of truth for every type that crosses a language boundary. Generation runs in one direction:

```text
zod schemas (packages/*: *_SCHEMAS)
   └─► JSON Schema                schema/*.json                                   bun run schema
         └─► Swift types          swift/AgentBridgeKit/Sources/AgentBridgeKit/Generated/   bun run codegen
capability cards (spec/capabilities/*.yaml)
   └─► documentation; behavior is tested by the conformance suites
```

- `schema.ts` writes one file per entry of `PROTOCOL_SCHEMAS`, `TERM_SCHEMAS`, `RAW_SCHEMAS`, `ADAPTER_SCHEMAS` and `BRIDGE_SCHEMAS` (collected in `named.ts`), and removes files for types that no longer exist. `bun run schema --check` only compares, for CI.
- `PROTOCOL_SCHEMAS` is collected, not listed (`packages/protocol/src/registry.ts`): every schema the protocol exports as `<Name>Schema` is `<Name>`, except the scalar building blocks kept inline (bounded integers, bytes, timestamps). Method parameters and results, and notification parameters, that are not exported are named after their method (`SessionCloseParams`, `SessionsWatchResult`, `HostsChangedParams`), so every method has the types the Swift generator needs. Tests fail when one is missing.
- TypeScript needs no generated code: its types are inferred from the same schemas.

## Swift

`swift.ts` reads `schema/` and writes the Swift types of [`AgentBridgeKit`](../../swift/AgentBridgeKit/), one file per schema, plus what the package's tests need: a table of the types by schema name and samples of every schema. The results are committed. `bun run codegen --check` fails when they are out of date; CI runs it. Every generated file starts with `// swift-format-ignore-file`: the generator, not swift format, decides their layout, so the check holds.

It is a small generator written for the patterns these schemas use (D41), not a general one: a pattern it has no rule for is an error, so a new one gets a rule instead of a guess. The model is in `swift/model.ts`, schema predicates in `swift/schema.ts`, the Swift text in `swift/emit.ts`, the samples in `swift/samples.ts`.

### Rules

| Schema | Swift |
| --- | --- |
| object with `properties` | `struct`: a `var` per property, a memberwise `init`, an explicit `Codable` implementation |
| object with `properties` and `oneOf` branches each requiring one optional field | a struct that checks exactly one of the fields is present when decoding. Round-trip samples exercise each choice with the shared fields. A boolean `const` is checked when decoding too. |
| object `not` matching a required boolean and a union tag | reject their combination on decode, including tags preserved by the unknown variant |
| array `not.contains` matching a required enum field, or `allOf.items` requiring a field with `not.const` | reject a listed value when present, or require the member and reject the excluded value. Compare raw open-enum values so future values survive. |
| tagged union: `oneOf`/`anyOf` of objects that all hold one member as a distinct string `const` (`type`, `kind`, `method`, `mode`, `from`) | `enum` with a case per variant and `case unknown(JSONValue)`, which keeps any other tag verbatim; a computed property named after the tag (`Event.type`, `Command.method`) |
| known-or-unknown union: `anyOf: [KnownX, UnknownX]` (`Event`, `ItemBody`, `ToolContent`) or a tagged union whose last option is a catch-all (`Controller`) | the same `enum`; a known tag that does not decode is kept as `.unknown` too, as zod keeps it. `KnownX` becomes a `typealias` of `X`; `UnknownX` a struct with the tag and `extra` |
| a variant with no members besides the tag | a case without a value (`Controller.local`) |
| a variant with one required member besides the tag | a case carrying that member: unlabeled when it is a named type or has the case's name (`.itemAdded(Item)`, `.sessionSubscribe(SubscribeParams)`, `InputPart.text(String)`), labeled otherwise (`InputPart.file(path:)`, `Controller.client(conn:)`) |
| any other variant | a nested struct named after the tag (`ItemBody.UserMessage`), which also writes the tag |
| untagged union (`RawData`, `SessionRewindResult`, `SessionForkResult`) | `enum` tried in order, the first that decodes wins (zod's union semantics); an inline object with one member is carried as that member (`RawData.text(String)`); a string `const` becomes a case without a value |
| string with a `pattern` | `String`. The round-trip tests use `examples` for valid sample inputs when supplied. |
| open enum: a string with `examples` and no `pattern` | `RawRepresentable` struct: a static constant per known value, `knownValues`, `isKnown`; any other string decodes and is written back. When the description names a fallback ("Unknown values are treated as `x`."), `normalized` gives it |
| closed enum: a string with `enum` or `const` | `enum: String, CaseIterable`; another value does not decode |
| optional field (not in `required`) | `T?`; an explicit `null` reads as `nil` |
| optional field that may be `null` (`anyOf: [T, null]`, `type: [T, "null"]`) | `Patch<T>`: `.absent`, `.null` or `.value(T)`, written back as it came |
| field with a `default` | `T`, the default filled in when absent and always written |
| optional field of any JSON | `JSONValue?`: absent is `nil`, `null` is `.null` |
| `format: date-time` | `Timestamp`: the text as received, with `date` and `milliseconds` parsed (fractions and offsets accepted); one made from a `Date` is written with milliseconds |
| `contentEncoding: base64` | `Data`, read and written as standard base64 with padding |
| `integer`, `number`, `boolean`, `array` (including homogeneous `prefixItems` tuples), object with only `additionalProperties` | `Int`, `Double`, `Bool`, `[T]`, `[String: T]` |
| `JsonValue`, `JsonObject`, `Capabilities` | hand-written: `JSONValue`, `JSONObject`, `Capabilities` (which drops malformed entries, as the codec in zod does) |
| unknown members | ignored; objects with a catch-all (`additionalProperties` holding JSON) keep them in `extra` |
| `minimum`, `maximum`, `exclusiveMinimum`, `minLength`, `maxLength`, `minItems`, `maxItems` | checked when decoding (zod checks them too); `propertyNames` patterns are not (zod does not check them either) |

Names: types keep the schema's name (`JsonValue` → `JSONValue`); properties and cases are lower camel case (`has_more_before` → `hasMoreBefore`, `session/subscribe` → `sessionSubscribe`), in backticks when they are keywords. A nested type is named after its property, singular for arrays (`ConfigOption.choices` → `ConfigOption.Choice`). Machine names never appear. When the name is taken (a top-level type, a Swift type, an enclosing type or a sibling): a field's `Error` becomes `ErrorInfo` (`Turn.ErrorInfo`) and its `Type` takes the enclosing type's last word (`FormField.FieldType`); a variant or other name gets that word after it (`ItemBody.ErrorBody`, `ToolContent.CommandContent`). Four names that rule would make awkward are listed in `NESTED_NAMES`: `ScreenSnapshot.CursorPosition`, `ToolContent.Match`, `HookDecision.Allow.QuestionAnswer`, `TerminalQuirks.AnswerMode`.

AgentBridgeKit also generates extensions from the schemas. `Session.applying(_: SessionPatch)` uses the fields the two types share and merges `ext` by namespace. In `SessionStatus.merging(_:)` an absent field keeps its value, `null` clears it and a value replaces it.

`BackgroundState.maxEndedTasks` exposes the `maxItems` bound of `BackgroundState.ended`. Generation fails if that bound is missing. TypeScript clients import `MAX_ENDED_TASKS` from `@agent-bridge/protocol`, where the schema sets the same bound.

### Exceptions and differences from zod

- Every tagged union keeps an unknown tag as `.unknown`, also the closed ones (`Command`, `InputPart`, `SubscribeResult`, …), where zod refuses the whole value. A client keeps a part it does not know instead of failing a snapshot. Callers that must refuse, refuse `.unknown` (the client engine reports a `SubscribeResult.unknown` as a protocol error).
- A variant carried as its only member (`.itemAdded(Item)`) changes to a nested struct when a member is added to it. Before the first dated protocol version that is accepted (D1).
- `null` in an optional field that does not allow it decodes as absent; zod refuses it.

### Samples

`swift/samples.ts` makes samples of every schema from the JSON Schema: each variant of a union with all its fields and with the required ones only, an object with an unknown member, an open enum with an unknown value, and, for unions that keep unknown variants, an unknown variant and a known one that does not parse. Each sample is parsed by the zod schema it came from; the parse must succeed, and its JSON form is what the Swift type must write back (defaults filled in, unknown members dropped). They are written to `swift/AgentBridgeKit/Tests/Samples/schema-samples.json`, which the round-trip tests read.

### Product schemas

Products that build on `AgentBridgeKit` can generate Swift types for their own JSON Schema directory with the same rules so both layers share `JSONValue`, `JSONObject`, `Timestamp`, `Patch`, `Capabilities`, coding helpers and any referenced ABP types (`Session`, `SessionSummary`, `FirstInput`, `InputReceipt`, …):

```sh
bun tools/codegen/swift.ts --schema path/to/schema --out path/to/Generated --module AtriumKit
bun tools/codegen/swift.ts --schema path/to/schema --out path/to/Generated --module AtriumKit --check
```

Or programmatically via `tools/codegen/swift/index.ts` (`generateSwift`, `renderSwift`).

- Generated files start with `// @generated for <Module> by ABP Swift codegen. Do not edit.` and `// swift-format-ignore-file`, and `import AgentBridgeKit` next to `import Foundation`.
- By default, ABP's `schema/` is loaded read-only as external schemas so `$ref`s to ABP types resolve without regenerating them (override with `--external-schema <dir>` or disable with `--no-external-schema`).
- Pass `--registry <file>` to also emit a test type-registry file for round-trip tests.
