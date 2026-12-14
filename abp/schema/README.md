# Schema

JSON Schema (draft 2020-12) for every type that crosses a language boundary: the wire types, the screen snapshot format, the terminal log entry, adapter launch and hook data, and the bridge engine's configuration, inputs and outputs. One file per type, including the parameters and result of every method (`SessionCloseParams`, `SessionsWatchResult`) and the parameters of every capability that has some (`SteeringParams`); references between them are relative (`Session.json`).

The files are generated from the zod schemas in the packages by `bun run schema` ([`tools/codegen`](../tools/codegen/)); do not edit them by hand. CI fails when they are out of date. The Swift types of [`AgentBridgeKit`](../swift/) are generated from them by `bun run codegen`.

The schemas describe the JSON form as it is accepted: optional fields are not required, unknown members are allowed, open enums are plain strings with the known values as `examples`, and bytes are standard base64 with padding.
