import AgentBridgeKit
import Foundation
import Testing

/// What the client engine spends on a long timeline, as the TypeScript import benchmark
/// (`tools/bench`) measures it: a session of many turns decoded while the client is subscribed
/// (every event live, five per turn), then paged back from its last 50 turns to its first, 50 turns
/// a page. The gate runs it small and checks what it ends with, not how fast;
/// `ABP_SWIFT_BENCH=<turns>` runs it at that size and prints the times (build with `-c release`).
/// A `session/event` notification, for decoding its envelope.
struct RPCNotificationEnvelope: Decodable {
    var params: EventEnvelope
}

@Suite struct TimelineCostTests {
    static let benchTurns = Int(ProcessInfo.processInfo.environment["ABP_SWIFT_BENCH"] ?? "") ?? 0
    static let at = "2026-01-01T00:00:00.000Z"
    static let source = #"{"decoder":"example","decoder_version":"1","channel":"transcript"}"#

    static func turn(_ n: Int, pos: Int, status: String) -> String {
        #"{"id":"t\#(n)","pos":\#(pos),"initiator":{"kind":"user"},"status":"\#(status)","started_at":"\#(at)"}"#
    }

    static func item(_ id: String, turn n: Int, pos: Int, rev: Int, user: Bool, text: String) -> String {
        let body = user ? #"{"type":"user_message","text":"\#(text)"}"# : #"{"type":"agent_message","text":"\#(text)"}"#
        return
            #"{"id":"\#(id)","turn":"t\#(n)","pos":\#(pos),"rev":\#(rev),"actor":{"kind":"\#(user ? "user" : "agent")"},"created_at":"\#(at)","final":\#(rev > 1),"fallback":"\#(text)","body":\#(body),"source":\#(source)}"#
    }

    /// The five events of turn `n`, starting at `seq`: started, the prompt, the answer added then
    /// final, the turn completed. Every entry's `pos` is the seq of the event that added it.
    static func events(turn n: Int, seq: Int) -> [String] {
        [
            #"{"type":"turn_started","turn":\#(turn(n, pos: seq, status: "running"))}"#,
            #"{"type":"item_added","item":\#(item("u\(n)", turn: n, pos: seq + 1, rev: 1, user: true, text: "prompt \(n)"))}"#,
            #"{"type":"item_added","item":\#(item("a\(n)", turn: n, pos: seq + 2, rev: 1, user: false, text: "draft"))}"#,
            #"{"type":"item_updated","item":\#(item("a\(n)", turn: n, pos: seq + 2, rev: 2, user: false, text: "answer \(n)"))}"#,
            #"{"type":"turn_updated","turn":\#(turn(n, pos: seq, status: "completed"))}"#,
        ]
    }

    static func frame(_ json: String) -> Data {
        Frame(kind: .rpc, payload: Data(json.utf8)).encoded
    }

    static func session(_ id: String) -> String {
        #"{"id":"\#(id)","agent":{"id":"example","support":"supported"},"source":"terminal","state":{"presence":"live","activity":"idle","since":"\#(at)","fresh":true},"created_at":"\#(at)","updated_at":"\#(at)","last_activity_at":"\#(at)"}"#
    }

    /// Sends a request and answers it with `result`.
    static func answer(_ engine: inout ClientEngine, _ command: Command, result: String) -> Data? {
        guard case .send(_, let request?)? = engine.command(command).first, case .int(let id) = request else { return nil }
        return frame(#"{"jsonrpc":"2.0","id":\#(id),"result":\#(result)}"#)
    }

    static func ms(_ duration: Duration) -> Int {
        Int(duration.components.seconds * 1000 + duration.components.attoseconds / 1_000_000_000_000_000)
    }

    @Test func aLongTimelineLiveThenPagedBack() throws {
        let turns = Self.benchTurns > 0 ? Self.benchTurns : 120
        let clock = ContinuousClock()

        // Live: subscribed to an empty session, then every event as the bridge decodes the file.
        var live = ClientEngine(configuration: ClientConfiguration(requestTimeoutMs: 1 << 40))
        let empty = #"{"mode":"snapshot","snapshot":{"session":\#(Self.session("s1")),"cursor":{"epoch":1,"seq":0},"has_more_before":false}}"#
        let subscribed = try #require(Self.answer(&live, .sessionSubscribe(SubscribeParams(session: "s1", tailTurns: 0)), result: empty))
        _ = live.receive(subscribed)
        var notifications: [String] = []
        var seq = 0
        for n in 1...turns {
            for event in Self.events(turn: n, seq: seq + 1) {
                seq += 1
                notifications.append(#"{"jsonrpc":"2.0","method":"session/event","params":{"session":"s1","epoch":1,"seq":\#(seq),"event":\#(event)}}"#)
            }
        }
        let frames = notifications.map(Self.frame)
        // The reducer alone, on events already decoded.
        let envelopes = try notifications.map { try decode(RPCNotificationEnvelope.self, $0).params }
        let initial = try decode(SessionSnapshot.self, #"{"session":\#(Self.session("s1")),"cursor":{"epoch":1,"seq":0},"has_more_before":false}"#)
        var draft = SnapshotDraft(initial)
        let reduceTime = clock.measure {
            for envelope in envelopes { _ = draft.apply(envelope) }
        }
        #expect(draft.snapshot.turns.count == turns)
        var changed = 0
        let liveTime = clock.measure {
            for bytes in frames {
                for output in live.receive(bytes) { if case .sessionChanged = output { changed += 1 } }
            }
        }
        let decoded = try #require(live.session("s1"))
        #expect(changed == seq)
        #expect(decoded.cursor == Cursor(epoch: 1, seq: seq))
        #expect(decoded.turns.count == turns && decoded.items.count == 2 * turns)
        #expect(decoded.turns.allSatisfy { $0.status == .completed })
        #expect(decoded.items.last?.id == "a\(turns)" && decoded.items.last?.rev == 2)

        // Paged back: the last 50 turns, then a page of the 50 before them until the first.
        let pageTurns = 50
        func entries(_ range: ClosedRange<Int>) -> (turns: String, items: String) {
            let ts = range.map { Self.turn($0, pos: 5 * $0 - 4, status: "completed") }
            let its = range.flatMap { n in
                [
                    Self.item("u\(n)", turn: n, pos: 5 * n - 3, rev: 1, user: true, text: "prompt \(n)"),
                    Self.item("a\(n)", turn: n, pos: 5 * n - 2, rev: 2, user: false, text: "answer \(n)"),
                ]
            }
            return (ts.joined(separator: ","), its.joined(separator: ","))
        }
        let firstLoaded = max(1, turns - pageTurns + 1)
        let tail = entries(firstLoaded...turns)
        let tailSnapshot =
            #"{"mode":"snapshot","snapshot":{"session":\#(Self.session("s2")),"cursor":{"epoch":1,"seq":\#(seq)},"turns":[\#(tail.turns)],"items":[\#(tail.items)],"has_more_before":\#(firstLoaded > 1),"before":"p\#(firstLoaded)"}}"#
        var paging = ClientEngine(configuration: ClientConfiguration(requestTimeoutMs: 1 << 40))
        _ = paging.receive(try #require(Self.answer(&paging, .sessionSubscribe(SubscribeParams(session: "s2", tailTurns: pageTurns)), result: tailSnapshot)))
        var pages: [(Command, String)] = []
        var end = firstLoaded - 1
        while end >= 1 {
            let start = max(1, end - pageTurns + 1)
            let page = entries(start...end)
            pages.append(
                (
                    .sessionHistory(HistoryParams(session: "s2", before: "p\(end + 1)", turns: pageTurns, epoch: 1)),
                    #"{"turns":[\#(page.turns)],"items":[\#(page.items)],"interactions":[],"has_more_before":\#(start > 1)\#(start > 1 ? #","before":"p\#(start)""# : "")}"#
                ))
            end = start - 1
        }
        let pagingTime = clock.measure {
            for (command, result) in pages {
                if let bytes = Self.answer(&paging, command, result: result) { _ = paging.receive(bytes) }
            }
        }
        let paged = try #require(paging.session("s2"))
        #expect(paged.turns.count == turns && paged.items.count == 2 * turns)
        #expect(paged.turns.first?.id == "t1" && paged.hasMoreBefore == false)
        #expect(zip(paged.turns, paged.turns.dropFirst()).allSatisfy { $0.pos < $1.pos })

        if Self.benchTurns > 0 {
            print(
                "swift client: \(turns) turns live (\(seq) events) through the engine in \(Self.ms(liveTime)) ms (the decoded events applied alone: \(Self.ms(reduceTime)) ms); \(pages.count) history pages back to the first turn in \(Self.ms(pagingTime)) ms"
            )
        }
    }
}
