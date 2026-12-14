import AgentBridgeKit
import Foundation
import Testing

@Suite struct FrameTests {
    @Test func encodesTheHeader() {
        let frame = Frame(kind: .terminalOutput, channel: 0x0102, payload: Data([0xAA, 0xBB]))
        #expect(frame.encoded == Data([1, 2, 1, 2, 0, 0, 0, 2, 0xAA, 0xBB]))
    }

    @Test func decodesFramesSplitAnywhere() {
        let frames = [
            Frame(kind: .rpc, payload: Data(#"{"jsonrpc":"2.0","method":"x"}"#.utf8)),
            Frame(kind: .terminalOutput, channel: 7, payload: Data()),
            Frame(kind: FrameKind(rawValue: 42), channel: 1, payload: Data([1, 2, 3])),
        ]
        let bytes = frames.reduce(into: Data()) { $0.append($1.encoded) }
        for size in [1, 3, 8, bytes.count] {
            var decoder = FrameDecoder()
            var out: [Frame] = []
            var at = 0
            while at < bytes.count {
                let end = min(at + size, bytes.count)
                let (decoded, error) = decoder.push(bytes[at..<end])
                #expect(error == nil)
                out += decoded
                at = end
            }
            #expect(out == frames)
            #expect(decoder.buffered == 0)
        }
    }

    @Test func anUnknownVersionIsFatalAndStays() {
        var decoder = FrameDecoder()
        let good = Frame(kind: .rpc, payload: Data("{}".utf8)).encoded
        let (frames, error) = decoder.push(good + Data([2, 1, 0, 0, 0, 0, 0, 0]))
        #expect(frames.count == 1)
        #expect(error == .unsupportedVersion(2))
        #expect(decoder.push(good).error == .unsupportedVersion(2))
    }

    @Test func anOversizedPayloadIsFatal() {
        var decoder = FrameDecoder(maxPayload: 4)
        #expect(decoder.push(Data([1, 1, 0, 0, 0, 0, 0, 5])).error == .tooLarge(length: 5, max: 4))
    }

    @Test func manySmallFramesStayLinear() {
        var decoder = FrameDecoder()
        let one = Frame(kind: .terminalOutput, channel: 1, payload: Data([65])).encoded
        var count = 0
        for _ in 0..<20_000 { count += decoder.push(one).frames.count }
        #expect(count == 20_000)
        #expect(decoder.buffered == 0)
    }
}

@Suite struct JSONRPCTests {
    func parse(_ text: String) throws(WireError) -> RPCPacket {
        try RPCPacket(parsing: Data(text.utf8))
    }

    @Test func parsesTheThreeShapes() throws {
        #expect(try parse(#"{"jsonrpc":"2.0","id":1,"method":"ping","params":{}}"#) == .single(.request(id: 1, method: "ping", params: [:])))
        #expect(try parse(#"{"jsonrpc":"2.0","method":"session/event"}"#) == .single(.notification(method: "session/event", params: nil)))
        #expect(try parse(#"{"jsonrpc":"2.0","id":"a","result":null}"#) == .single(.response(id: "a", outcome: .success(.null))))
        #expect(
            try parse(#"{"jsonrpc":"2.0","id":null,"error":{"code":-32600,"message":"no","data":{"name":"batch_not_supported"}}}"#)
                == .single(.response(id: nil, outcome: .failure(RPCError(code: -32600, message: "no", data: ["name": "batch_not_supported"]))))
        )
        #expect(try parse(#"[{"jsonrpc":"2.0","method":"a"}]"#) == .batch([.notification(method: "a", params: nil)]))
    }

    @Test func refusesWhatIsNotJSONRPC() {
        let invalid = [
            #"{"id":1,"method":"x"}"#,
            #"{"jsonrpc":"2.0","id":1.5,"method":"x"}"#,
            #"{"jsonrpc":"2.0","id":9007199254740992,"method":"x"}"#,
            #"{"jsonrpc":"2.0","id":null,"method":"x"}"#,
            #"{"jsonrpc":"2.0","method":"x","params":3}"#,
            #"{"jsonrpc":"2.0","id":1}"#,
            #"{"jsonrpc":"2.0","id":1,"result":1,"error":{"code":1,"message":""}}"#,
            #"{"jsonrpc":"2.0","result":1}"#,
            #"{"jsonrpc":"2.0","id":1,"error":{"code":1.5,"message":""}}"#,
            "[]",
            "3",
        ]
        for text in invalid {
            #expect(throws: WireError.self, "\(text)") { try parse(text) }
        }
        #expect(throws: WireError.json("payload is not valid UTF-8")) { try RPCPacket(parsing: Data([0x7B, 0xFF, 0x7D])) }
        #expect(throws: WireError.self) { try parse("{") }
        #expect(throws: WireError.self) { try parse("\u{FEFF}{}") }
    }

    @Test func membersItDoesNotKnowAreIgnored() throws {
        #expect(try parse(#"{"jsonrpc":"2.0","method":"x","trace":"t"}"#) == .single(.notification(method: "x", params: nil)))
    }

    @Test func encodesMessages() throws {
        let message = RPCMessage.request(id: 3, method: "session/subscribe", params: ["session": "s1"])
        #expect(String(decoding: message.encoded, as: UTF8.self) == #"{"id":3,"jsonrpc":"2.0","method":"session/subscribe","params":{"session":"s1"}}"#)
        #expect(try RPCPacket(parsing: message.encoded) == .single(message))
        let error = RPCError(code: RPCError.methodNotFound, message: "no", data: ["name": "method_not_found"])
        #expect(error.name == "method_not_found")
        #expect(error.errorData?.name == "method_not_found")
    }
}
