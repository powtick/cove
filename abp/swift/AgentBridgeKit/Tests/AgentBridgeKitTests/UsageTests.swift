import AgentBridgeKit
import Foundation
import Testing

/// The example in `swift/README.md`, against a scripted bridge: what a product writes compiles and
/// works.
@Suite struct UsageTests {
    /// A transport that records what is written.
    final class Socket {
        var written: [Data] = []
        var closed = false
        func write(_ bytes: Data) { written.append(bytes) }
        func close() { closed = true }
    }

    final class Connection {
        private var engine = ClientEngine(configuration: ClientConfiguration(capabilities: ["stream.delta@1": [:]]))
        private let socket: Socket
        private(set) var shown: [String] = []
        private(set) var errors: [String] = []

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
        func tick(nowMs: Int) { handle(engine.tick(nowMs: nowMs)) }

        private func handle(_ outputs: [ClientOutput]) {
            for output in outputs {
                switch output {
                case .send(let bytes, _):
                    socket.write(bytes)
                case .sessionChanged(let id):
                    guard let snapshot = engine.session(id) else { break }
                    render(snapshot.items)
                case .resync(let id, _, let after):
                    handle(engine.command(.sessionSubscribe(SubscribeParams(session: id, after: after))))
                case .response(_, .failure(let error)):
                    errors.append(error.name ?? error.message)
                case .fatal:
                    socket.close()
                default:
                    break
                }
            }
        }

        private func render(_ items: [Item]) {
            shown = items.map { item in
                switch item.body {
                case .userMessage(let message): return "> \(message.text)"
                case .agentMessage(let message): return message.text
                case .toolCall(let call): return "[\(call.kind.normalized)] \(call.title)"
                default: return item.fallback
                }
            }
        }
    }

    static func frame(_ json: String) -> Data {
        Frame(kind: .rpc, payload: Data(json.utf8)).encoded
    }

    @Test func theReadmeExampleWorks() throws {
        let socket = Socket()
        let connection = Connection(socket: socket)
        connection.open("s1")
        connection.received(
            UsageTests.frame(
                #"""
                {"jsonrpc":"2.0","id":2,"result":{"mode":"snapshot","snapshot":{"session":\#(EngineTests.session),
                 "cursor":{"epoch":1,"seq":2},
                 "turns":[{"id":"t1","pos":1,"initiator":{"kind":"user"},"status":"running","started_at":"2026-01-01T00:00:00.000Z"}],
                 "items":[\#(EngineTests.item("i1", rev: 1, pos: 2, text: "Hello"))],"has_more_before":false}}}
                """#
            )
        )
        #expect(connection.shown == ["Hello"])
        connection.prompt("s1", "Go on", inputID: "in-1")
        connection.received(UsageTests.frame(#"{"jsonrpc":"2.0","id":3,"error":{"code":-32003,"message":"no","data":{"name":"capability_missing"}}}"#))
        #expect(connection.errors == ["capability_missing"])
        // A gap: the example subscribes again after its cursor.
        connection.received(UsageTests.frame(#"{"jsonrpc":"2.0","method":"session/event","params":{"session":"s1","epoch":1,"seq":9,"event":{"type":"x"}}}"#))
        let resubscribe = try #require(socket.written.last)
        let request = ClientCaseRunner.framesJSON(resubscribe)[0]?["json"]
        #expect(request?["method"] == "session/subscribe")
        #expect(request?["params"] == ["session": "s1", "after": ["epoch": 1, "seq": 2]])
        connection.received(Data([9, 9, 9, 9, 9, 9, 9, 9]))
        #expect(socket.closed)
        #expect(socket.written.count == 4)  // initialize, subscribe, prompt, subscribe again
    }
}
