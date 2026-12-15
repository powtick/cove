# Swift

[`AgentBridgeKit`](AgentBridgeKit/) is the Swift package for Apple-platform clients (iOS 17, macOS 14), in Swift 6 language mode with strict concurrency checking, with no dependencies besides Foundation. Like every client, it is a native implementation rather than a binding:

- **Types** are generated from the JSON Schema in [`schema/`](../schema/) by [`tools/codegen`](../tools/codegen/README.md#swift), keeping the compatibility rules: unknown fields ignored, open enums, unknown variants of tagged unions kept, absent and `null` kept apart in patches. Known records obey the same cross-field rules as TypeScript. A background notification must be visible. Active tasks cannot have a terminal status, and recent results cannot be running.
- **The client engine** (`ClientEngine`) is a native Swift port of `@agent-bridge/client`: a state machine that takes bytes and the time and returns the frames to send and the events to act on (including generic extension `request(method:params:)`, `.hostChanged(HostInfo)` for `hosts/changed` and `.notification(method:params:)` for `_<ns>/…` extension notifications). It opens no socket and starts no timer.
- **Behavior** is pinned by the language-neutral cases in [`spec/client-cases/`](../spec/client-cases/): the package's tests run every case, just as the TypeScript engine does.

It is the client side only. The bridge, the aggregator, the adapters and the conformance suites exist in TypeScript alone; the types of the bridge's own messages (bridge inputs and outputs, the store link) are generated too, but a client has no use for them. The transport, the clock and what is shown, terminal output included (the engine hands over a terminal channel's bytes and does not emulate a terminal), are the product's.

To reopen a session, call `restoreSession(_:)` with the snapshot saved from this bridge, then subscribe with that snapshot’s cursor as `after`. The engine keeps the loaded pages during replay, discards transient status and terminal channels, and ignores the effects of older pending replies. Use `isSessionSynced(_:)` to wait for a replacement snapshot or the end of replay before enabling actions.

## Generate

Generated decoders check boolean constants. When an object's `oneOf` alternatives each require a different optional field, the decoder checks that exactly one is present. The generated samples exercise every alternative.

Use `BackgroundState.maxEndedTasks` to bound a local list of recently completed tasks. The generator reads the limit from the same `ended.maxItems` value that the decoder enforces.

The generated files are committed. After a change to the zod schemas:

```sh
bun run schema     # zod → schema/*.json
bun run codegen    # schema/ → swift/AgentBridgeKit/Sources/AgentBridgeKit/Generated/, the test samples
bun run codegen --check   # what CI runs: fails when the generated Swift is out of date
```

Do not edit `Generated/`; change the generator ([rules](../tools/codegen/README.md#rules)) or the schemas. Products built on `AgentBridgeKit` can generate their own Swift types from a JSON Schema directory with `bun tools/codegen/swift.ts --schema <dir> --out <dir> --module <Name>` ([details](../tools/codegen/README.md#product-schemas)); the foundation types (`JSONValue`, `JSONObject`, `Timestamp`, `Patch`, `Capabilities`) and coding helpers (`AnyCodingKey`, `schemaViolation`, `decodePatch`/`encodePatch`, …) are public for those generated files to import.

## Build and test

Any Swift 6 toolchain works: Xcode 16 or later, or a toolchain from swift.org on Linux.

```sh
cd swift/AgentBridgeKit
swift format lint --strict --recursive Package.swift Sources Tests   # or bun run lint:swift
swift build -Xswiftc -warnings-as-errors
swift test -Xswiftc -warnings-as-errors
```

Formatting is swift format's, with the package's [`.swift-format`](AgentBridgeKit/.swift-format) (4 spaces, 160 columns): `bun run format:swift` rewrites the hand-written files. The generated ones start with `// swift-format-ignore-file` and keep the generator's layout.

The tests run every client case in `spec/client-cases/`, decode and encode samples of every schema (`Tests/Samples/schema-samples.json`, checked against zod when generated), and cover the compatibility rules, the frames, JSON-RPC, timestamps, the reducer, and the JSON parser against Foundation's `JSONDecoder` (the repository's JSON, edge cases, random texts). They read the repository's files, so run them from a checkout. `TimelineCostTests` runs the client on a long timeline as the TypeScript import benchmark does ([`tools/README.md`](../tools/README.md#import-benchmark)): small in the gate, at any size with `ABP_SWIFT_BENCH=20000 swift test -c release --filter TimelineCostTests`, which prints the times.

CI checks the formatting, builds and tests the package on Linux in the official `swift` container when `swift/`, `schema/`, `spec/client-cases/` or `tools/codegen/` change. There is no macOS runner (D59): the package uses Foundation only, no Apple-only API.

## Use

The product owns the transport (a WebSocket, a pipe, a relay) and the clock; the engine owns the protocol. Every call returns outputs: write `.send` bytes to the transport and react to the rest.

```swift
import AgentBridgeKit

final class Connection {
    private var engine = ClientEngine(configuration: ClientConfiguration(capabilities: ["stream.delta@1": [:]]))
    private let socket: Socket  // the product's transport

    init(socket: Socket) {
        self.socket = socket
        handle(engine.initialize(client: ClientInfo(name: "atrium-ios", version: "1.0")))
    }

    func open(_ session: String) {
        handle(engine.command(.sessionSubscribe(SubscribeParams(session: session))))
    }

    func prompt(_ session: String, _ text: String, inputID: String) {
        handle(engine.command(.sessionPrompt(SessionPromptParams(session: session, inputID: inputID, parts: [.text(text)]))))
    }

    func received(_ bytes: Data) { handle(engine.receive(bytes)) }
    func tick(nowMs: Int) { handle(engine.tick(nowMs: nowMs)) }  // about once a second

    private func handle(_ outputs: [ClientOutput]) {
        for output in outputs {
            switch output {
            case .send(let bytes, _):
                socket.write(bytes)
            case .sessionChanged(let id):
                guard let snapshot = engine.session(id) else { break }
                render(snapshot.turns, snapshot.items, snapshot.interactions)
            case .resync(let id, _, let after):
                // Missed events: replay after the cursor; otherwise a new snapshot.
                handle(engine.command(.sessionSubscribe(SubscribeParams(session: id, after: after))))
            case .stream(let id, let item):
                showStreaming(item, engine.streamText(session: id, item: item)?.text)
            case .response(let request, .failure(let error)):
                report(request, error.name ?? error.message)
            case .fatal:
                socket.close()  // the stream cannot be resynchronized: reconnect with a new engine
            default:
                break
            }
        }
    }
}
```

Item bodies, events and the other tagged unions are enums with an `.unknown(JSONValue)` case that keeps a variant this version does not know, so new variants never fail a snapshot. Open enums are structs whose unknown values decode too; `normalized` gives the value to treat them as:

```swift
for item in snapshot.items {
    switch item.body {
    case .userMessage(let message): showPrompt(message.text)
    case .agentMessage(let message): showMarkdown(message.text)
    case .toolCall(let call): showTool(call.title, call.status, kind: call.kind.normalized)
    default: showText(item.fallback)  // other types, known or not
    }
}
```

[`UsageTests.swift`](AgentBridgeKit/Tests/AgentBridgeKitTests/UsageTests.swift) runs this example against a scripted bridge.

The pieces work on their own too: `FrameDecoder` and `Frame` for the binary frames, `RPCPacket` and `RPCMessage` for JSON-RPC, `JSONValue(parsing:)` and `decode(as:)` for JSON (read in one pass, then decoded from the parsed value, with the results of `JSONDecoder`; D86), and `SessionSnapshot.applying(_:)`, `merging(_:)` and `expanding(_:)` for the reducer; `SnapshotDraft` applies event after event in place, as the engine does, without copying the timeline for each.
