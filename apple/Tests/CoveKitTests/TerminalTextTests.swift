import AgentBridgeKit
import Foundation
import Testing

@testable import CoveKit

/// A setup page's output: the node draws a terminal's text for every attach (ABP terminal.md).
@Suite("Terminal text", .timeLimit(.minutes(1)))
struct TerminalTextTests {
    /// A picture as the bridge sends it: a full reset, then what the node's emulator drew (`␛` for ESC).
    private static func picture(_ drawn: String) -> Data {
        Data("␛c\(drawn)".replacing("␛", with: "\u{1B}").utf8)
    }

    private static func text(_ drawn: String) -> String {
        #expect(TerminalPicture.opens(picture(drawn)))
        return TerminalPicture.text(picture(drawn))
    }

    @Test func picturesReadAsTheirRows() {
        // Drawn by @xterm/addon-serialize from a sign-in, an install with redrawn progress, and a colored wrap.
        let link = "https://example.com/authorize?id=" + String(repeating: "0123456789", count: 20)
        #expect(
            Self.text("␛[?2004h␛[1mOpening…\r\n␛[0mVisit: ␛[4m\(link)\r\n\r\n␛[0mPaste code > ")
                == "Opening…\nVisit: \(link)\n\nPaste code >")
        // design-lint: allow H14 CJK test data
        let done = "安装完成 ✓"
        #expect(
            Self.text("\r\nadded 2\r\n␛[31mnpm␛[0m ␛[5Cgap\r\n100%\r\n\(done)␛[1B␛[10D␛]0;npm\u{7}")
                == "added 2\nnpm      gap\n100%\n\(done)")
        #expect(Self.text("␛[41mabcdefghij-␛[1D␛[1X␛[0mklm\r\n␛]0;title␛\\␛(Bend") == "abcdefghijklm\nend")
        #expect(Self.text("") == "")
        #expect(Self.text("cut ␛[31") == "cut")
        #expect(!TerminalPicture.opens(Data("live".utf8)))
    }

    @Test func aPageFollowsATerminalByAttachingAgain() async throws {
        let fixture = try MockHubFixture.loadDefault()
        let first = ScriptedWebSocketConnection()
        let second = ScriptedWebSocketConnection()
        let gate = ControllableDelayGate()
        let client = DomainClient(
            domain: try fixture.makeDomainRecord(), credential: DomainCredential(token: "cvc_terminal"),
            clientVersion: "0.2.0", transport: SequencedWebSocketTransport(connections: [first, second]),
            backoff: BackoffPolicy(initialDelayMs: 500), sleepMs: { try await gate.wait(ms: $0) }, onEvent: { _ in })
        await client.start()
        try await first.completeHandshake(fixture: fixture)

        let (texts, sink) = AsyncStream.makeStream(of: String.self)
        var shown = texts.makeAsyncIterator()
        let page = Task { await client.readTerminal("s1") { sink.yield($0) } }
        // Live output can follow the picture at once: it is not part of the text, and it calls for a new picture.
        try await answerAttach(first, channel: 1, "first", then: ["live"])
        #expect(await shown.next() == "first")
        await gate.waitForPendingDelay(ms: 1_000)
        first.yield(.binary(output(1, "more")))
        #expect(await gate.resumeFirst(ms: 1_000))
        try await answerAttach(first, channel: 2, "second")
        #expect(await shown.next() == "second")

        // The code and Return go to the channel of the latest attach, as two writes and without control characters.
        try await client.typeLine(" ab\u{1B}c\r\n", into: "s1")
        #expect(try typed(await first.nextSentFrame()) == [2: "abc"])
        #expect(try typed(await first.nextSentFrame()) == [2: "\r"])

        first.yield(.closed(.normal))
        await gate.waitForPendingDelay(ms: 500)
        await #expect(throws: CoveCallError.notConnected) { try await client.typeLine("late", into: "s1") }
        #expect(await gate.resumeFirst(ms: 500))
        try await second.completeHandshake(fixture: fixture)
        try await answerAttach(second, channel: 1, "back")
        #expect(await shown.next() == "back")

        page.cancel()
        let detach = try await second.nextRequest()
        #expect(detach.method == "terminal/detach" && detach.params?["session"]?.stringValue == "s1")
        second.yield(.binary(WireFrameCodec.rpcSuccess(id: detach.id, result: .object([:]))))
        await page.value
        await client.disconnect()
    }

    /// The answer names the channel; the picture, and any output after it, come right behind.
    private func answerAttach(
        _ connection: ScriptedWebSocketConnection, channel: Int, _ drawn: String, then live: [String] = []
    ) async throws {
        let request = try await connection.nextRequest()
        #expect(request.method == "terminal/attach" && request.params?["session"]?.stringValue == "s1")
        let info = TerminalInfo(channel: channel, writable: true, cols: 120, rows: 30, controller: .none)
        var bytes = try WireFrameCodec.rpcSuccess(id: request.id, encodable: info)
        bytes += Frame(kind: .terminalOutput, channel: UInt16(channel), payload: Self.picture(drawn)).encoded
        for text in live { bytes += output(channel, text) }
        connection.yield(.binary(bytes))
    }

    private func output(_ channel: Int, _ text: String) -> Data {
        Frame(kind: .terminalOutput, channel: UInt16(channel), payload: Data(text.utf8)).encoded
    }

    private func typed(_ bytes: Data) throws -> [UInt16: String] {
        var decoder = FrameDecoder()
        let frame = try #require(decoder.push(bytes).0.first)
        #expect(frame.kind == .terminalInput)
        return [frame.channel: String(decoding: frame.payload, as: UTF8.self)]
    }
}
