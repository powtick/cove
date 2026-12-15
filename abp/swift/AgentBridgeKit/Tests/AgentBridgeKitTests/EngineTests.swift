import AgentBridgeKit
import Foundation
import Testing

/// Engine and reducer behavior beyond the shared client cases.
@Suite struct EngineTests {
    static let session = #"""
        {"id":"s1","agent":{"id":"example","support":"supported"},"source":"terminal",
         "state":{"presence":"live","activity":"idle","since":"2026-01-01T00:00:00.000Z","fresh":true},
         "created_at":"2026-01-01T00:00:00.000Z","updated_at":"2026-01-01T00:00:00.000Z",
         "last_activity_at":"2026-01-01T00:00:00.000Z"}
        """#

    static func item(_ id: String, rev: Int, pos: Int, text: String) -> String {
        #"""
        {"id":"\#(id)","turn":"t1","pos":\#(pos),"rev":\#(rev),"actor":{"kind":"agent"},"created_at":"2026-01-01T00:00:00.000Z",
         "final":true,"fallback":"\#(text)","body":{"type":"agent_message","text":"\#(text)"},
         "source":{"decoder":"example","decoder_version":"1","channel":"transcript"}}
        """#
    }

    static func snapshot() throws -> SessionSnapshot {
        try decode(
            SessionSnapshot.self,
            #"""
            {"session":\#(session),"cursor":{"epoch":1,"seq":2},
             "turns":[{"id":"t1","pos":1,"initiator":{"kind":"user"},"status":"running","started_at":"2026-01-01T00:00:00.000Z"}],
             "items":[\#(item("i1", rev: 2, pos: 2, text: "two"))],"has_more_before":false}
            """#
        )
    }

    static func envelope(seq: Int, epoch: Int = 1, _ event: String) throws -> EventEnvelope {
        try decode(EventEnvelope.self, #"{"session":"s1","epoch":\#(epoch),"seq":\#(seq),"event":\#(event)}"#)
    }

    @Test func restoredSessionIgnoresOldUnsubscribeAndWaitsForReplay() throws {
        var engine = ClientEngine()
        let saved = try Self.snapshot()
        func rpc(_ json: String) -> Data { Frame(kind: .rpc, payload: Data(json.utf8)).encoded }
        _ = engine.command(.sessionUnsubscribe(.init(session: "s1")))
        engine.restoreSession(saved)
        #expect(!engine.isSessionSynced("s1"))
        _ = engine.command(.sessionSubscribe(.init(session: "s1", after: saved.cursor)))
        _ = engine.receive(rpc(#"{"jsonrpc":"2.0","id":2,"result":{"mode":"replay","cursor":{"epoch":1,"seq":3}}}"#))
        _ = engine.receive(rpc(#"{"jsonrpc":"2.0","id":1,"result":{}}"#))
        let event = try Self.envelope(seq: 3, #"{"type":"session_updated","patch":{"title":"new"}}"#)
        let message = RPCMessage.notification(method: "session/event", params: try JSONValue(encoding: event))
        _ = engine.receive(Frame(kind: .rpc, payload: message.encoded).encoded)
        #expect(!engine.isSessionSynced("s1"))
        _ = engine.receive(rpc(#"{"jsonrpc":"2.0","method":"session/synced","params":{"session":"s1","cursor":{"epoch":1,"seq":3}}}"#))
        #expect(engine.isSessionSynced("s1"))
        #expect(engine.session("s1")?.session.title == "new")
        #expect(engine.session("s1")?.items == saved.items)
    }

    @Test func failedPromptsStayInTheSnapshotWhileRetryable() throws {
        let snapshot = try EngineTests.snapshot()
        let failed = try EngineTests.envelope(
            seq: 3,
            #"""
            {"type":"input_updated","input":{"id":"p","rev":2,"kind":"prompt","parts":[],"state":"failed","retryable":true,
             "created_at":"2026-01-01T00:00:00.000Z","updated_at":"2026-01-01T00:00:01.000Z"}}
            """#
        )
        guard case .applied(let updated) = snapshot.applying(failed) else {
            Issue.record("not applied")
            return
        }
        #expect(updated.inputs.map(\.id) == ["p"])
        #expect(updated.inputs == EngineTests.reduceSlowly(snapshot, failed.event).inputs)
    }

    @Test func anUpdateWithTheSameRevIsIgnored() throws {
        let snapshot = try EngineTests.snapshot()
        let same = try EngineTests.envelope(seq: 3, #"{"type":"item_updated","item":\#(EngineTests.item("i1", rev: 2, pos: 2, text: "other"))}"#)
        guard case .applied(let applied) = snapshot.applying(same) else {
            Issue.record("not applied")
            return
        }
        #expect(applied.items == snapshot.items)
        #expect(applied.cursor == Cursor(epoch: 1, seq: 3))
        let newer = try EngineTests.envelope(seq: 3, #"{"type":"item_updated","item":\#(EngineTests.item("i1", rev: 3, pos: 2, text: "three"))}"#)
        guard case .applied(let updated) = snapshot.applying(newer) else {
            Issue.record("not applied")
            return
        }
        #expect(updated.items.first?.fallback == "three")
    }

    @Test func numberingComparesTheEpochFirst() throws {
        let snapshot = try EngineTests.snapshot()
        let unknown = #"{"type":"whatever"}"#
        #expect(snapshot.applying(try EngineTests.envelope(seq: 2, unknown)) == .duplicate)
        #expect(snapshot.applying(try EngineTests.envelope(seq: 1, epoch: 2, unknown)) == .epochChanged(expected: 1, got: 2))
        #expect(snapshot.applying(try EngineTests.envelope(seq: 5, unknown)) == .gap(expected: Cursor(epoch: 1, seq: 3), got: Cursor(epoch: 1, seq: 5)))
        guard case .applied(let applied) = snapshot.applying(try EngineTests.envelope(seq: 3, unknown)) else {
            Issue.record("not applied")
            return
        }
        #expect(applied.cursor.seq == 3)
        #expect(applied.items == snapshot.items)
    }

    @Test func itemsAreKeptInPosOrder() throws {
        var snapshot = try EngineTests.snapshot()
        for (seq, (id, pos)) in [("i0", 1), ("i3", 3), ("i2b", 2)].enumerated() {
            let envelope = try EngineTests.envelope(seq: 3 + seq, #"{"type":"item_added","item":\#(EngineTests.item(id, rev: 1, pos: pos, text: id))}"#)
            guard case .applied(let next) = snapshot.applying(envelope) else {
                Issue.record("not applied")
                return
            }
            snapshot = next
        }
        #expect(snapshot.items.map(\.id) == ["i0", "i1", "i2b", "i3"])
    }

    @Test func historyPagesMergeByRev() throws {
        let snapshot = try EngineTests.snapshot()
        let page = try decode(
            HistoryResult.self,
            #"""
            {"turns":[{"id":"t0","pos":0,"initiator":{"kind":"user"},"status":"completed","started_at":"2026-01-01T00:00:00.000Z"}],
             "items":[\#(EngineTests.item("i1", rev: 1, pos: 2, text: "old")),\#(EngineTests.item("i0", rev: 1, pos: 0, text: "zero"))],
             "interactions":[],"has_more_before":true,"before":"tok",
             "folds":[{"turn":"t0","hidden_items":2,"tool_counts":{"read":2}}]}
            """#
        )
        let merged = snapshot.merging(page)
        #expect(merged.turns.map(\.id) == ["t0", "t1"])
        #expect(merged.items.map(\.fallback) == ["zero", "two"])
        #expect(merged.hasMoreBefore)
        #expect(merged.before == "tok")
        #expect(merged.folds?.count == 1)
        let turn = try decode(
            TurnResult.self,
            #"""
            {"turn":{"id":"t0","pos":0,"initiator":{"kind":"user"},"status":"completed","started_at":"2026-01-01T00:00:00.000Z"},
             "items":[\#(EngineTests.item("i9", rev: 1, pos: 1, text: "hidden"))],"interactions":[]}
            """#
        )
        let expanded = merged.expanding(turn)
        #expect(expanded.folds == nil)
        #expect(expanded.items.map(\.id) == ["i0", "i9", "i1"])
    }

    /// The merging rule written the slow way: each entry upserted by `pos` in turn.
    static func upsertOneByOne(_ list: [(id: String, pos: Int, rev: Int)], _ page: [(id: String, pos: Int, rev: Int)], replaces: Bool) -> [String] {
        var out = list
        for value in page {
            if let known = out.first(where: { $0.id == value.id }), !(replaces && value.rev > known.rev) { continue }
            out.removeAll { $0.id == value.id }
            var at = out.count
            while at > 0, out[at - 1].pos > value.pos { at -= 1 }
            out.insert(value, at: at)
        }
        return out.map { "\($0.id).\($0.rev)" }
    }

    @Test func historyPagesMergeAsOneByOneInOnePass() throws {
        var seed: UInt64 = 7
        func random(_ n: Int) -> Int {
            seed = seed &* 6_364_136_223_846_793_005 &+ 1_442_695_040_888_963_407
            return Int((seed >> 33) % UInt64(n))
        }
        func turnJSON(_ t: (id: String, pos: Int, rev: Int)) -> String {
            #"{"id":"\#(t.id)","pos":\#(t.pos),"initiator":{"kind":"user"},"status":"completed","started_at":"2026-01-01T00:00:00.000Z"}"#
        }
        for _ in 0..<300 {
            let sorted = random(10) > 0
            func list(_ count: Int, _ ids: Int, _ prefix: String) -> [(id: String, pos: Int, rev: Int)] {
                var seen = Set<String>()
                var out: [(id: String, pos: Int, rev: Int)] = []
                for _ in 0..<count {
                    let entry = (id: "\(prefix)\(random(ids))", pos: random(20), rev: 1 + random(3))
                    if seen.insert(entry.id).inserted { out.append(entry) }
                }
                return sorted ? out.sorted { $0.pos < $1.pos } : out
            }
            let turns = list(random(12), 20, "t")
            let items = list(random(16), 25, "i")
            let pageTurns = (0..<random(6)).map { _ in (id: "t\(random(20))", pos: random(20), rev: 1) }
            let pageItems = (0..<random(10)).map { _ in (id: "i\(random(25))", pos: random(20), rev: 1 + random(3)) }
            let snapshot = try decode(
                SessionSnapshot.self,
                #"{"session":\#(EngineTests.session),"cursor":{"epoch":1,"seq":2},"turns":[\#(turns.map(turnJSON).joined(separator: ","))],"items":[\#(items.map { EngineTests.item($0.id, rev: $0.rev, pos: $0.pos, text: $0.id) }.joined(separator: ","))],"has_more_before":true}"#
            )
            let page = try decode(
                HistoryResult.self,
                #"{"turns":[\#(pageTurns.map(turnJSON).joined(separator: ","))],"items":[\#(pageItems.map { EngineTests.item($0.id, rev: $0.rev, pos: $0.pos, text: $0.id) }.joined(separator: ","))],"interactions":[],"has_more_before":false}"#
            )
            let merged = snapshot.merging(page)
            #expect(merged.turns.map { "\($0.id).1" } == EngineTests.upsertOneByOne(turns.map { (id: $0.id, pos: $0.pos, rev: 1) }, pageTurns, replaces: false))
            #expect(merged.items.map { "\($0.id).\($0.rev)" } == EngineTests.upsertOneByOne(items, pageItems, replaces: true))
        }
    }

    /// Upserts by `pos` the slow way: drops the entry with the same id, then inserts after the
    /// entries whose `pos` is not greater.
    static func upsertSlowly<T>(_ list: [T], _ value: T, id: (T) -> String, pos: (T) -> Int) -> [T] {
        var out = list.filter { id($0) != id(value) }
        var at = out.count
        while at > 0, pos(out[at - 1]) > pos(value) { at -= 1 }
        out.insert(value, at: at)
        return out
    }

    /// The rules written the slow way, copying the lists for every event, as the reducer did
    /// before drafts.
    static func reduceSlowly(_ s: SessionSnapshot, _ event: Event) -> SessionSnapshot {
        var out = s
        switch event {
        case .turnStarted(let turn):
            out.turns = upsertSlowly(s.turns, turn, id: \.id, pos: \.pos)
        case .turnUpdated(let turn):
            guard let i = s.turns.firstIndex(where: { $0.id == turn.id }) else { return s }
            out.turns[i] = turn
        case .itemAdded(let item), .itemUpdated(let item):
            if let known = s.items.first(where: { $0.id == item.id }) {
                guard item.rev > known.rev else { return s }
            } else if !s.turns.contains(where: { $0.id == item.turn }) {
                return s
            }
            out.items = upsertSlowly(s.items, item, id: \.id, pos: \.pos)
        case .interactionOpened(let interaction), .interactionUpdated(let interaction):
            if let i = s.interactions.firstIndex(where: { $0.id == interaction.id }) {
                guard interaction.rev > s.interactions[i].rev else { return s }
                out.interactions[i] = interaction
            } else {
                guard s.turns.contains(where: { $0.id == interaction.turn }) || interaction.state.isOpen else { return s }
                out.interactions.append(interaction)
            }
        case .inputUpdated(let input):
            let i = s.inputs.firstIndex { $0.id == input.id }
            if let i, input.rev <= s.inputs[i].rev { return s }
            if input.isFinal {
                guard let i else { return s }
                out.inputs.remove(at: i)
            } else if let i {
                out.inputs[i] = input
            } else {
                out.inputs.append(input)
            }
        default:
            return s
        }
        return out
    }

    @Test func aDraftAppliesEventsAsCopyingTheListsWouldAndNeverChangesASnapshotGivenOut() throws {
        var seed: UInt64 = 5
        func random(_ n: Int) -> Int {
            seed = seed &* 6_364_136_223_846_793_005 &+ 1_442_695_040_888_963_407
            return Int((seed >> 33) % UInt64(n))
        }
        let at = #""created_at":"2026-01-01T00:00:00.000Z""#
        let turnTemplate = try decode(Turn.self, #"{"id":"t","pos":0,"initiator":{"kind":"user"},"status":"running","started_at":"2026-01-01T00:00:00.000Z"}"#)
        let itemTemplate = try decode(Item.self, EngineTests.item("i", rev: 1, pos: 0, text: "v"))
        let interactionTemplate = try decode(
            Interaction.self,
            #"{"id":"p","occurrence":"p#1","rev":1,"turn":"t","kind":"permission","title":"Allow?","prompt":"Allow?","options":[],"state":"pending","answerable":[],\#(at),"source":{"decoder":"example","decoder_version":"1","channel":"hook"}}"#
        )
        let inputTemplate = try decode(
            PendingInput.self, #"{"id":"n","rev":1,"kind":"prompt","parts":[],"state":"queued",\#(at),"updated_at":"2026-01-01T00:00:00.000Z"}"#)
        func turn(_ id: String, _ pos: Int, _ status: TurnStatus = .running) -> Turn {
            var turn = turnTemplate
            (turn.id, turn.pos, turn.status) = (id, pos, status)
            return turn
        }
        func item(_ id: String, _ turn: String, _ pos: Int, _ rev: Int, _ text: String) -> Item {
            var item = itemTemplate
            (item.id, item.turn, item.pos, item.rev, item.fallback) = (id, turn, pos, rev, text)
            return item
        }
        func event() -> Event {
            switch random(6) {
            case 0:
                return .turnStarted(turn("t\(random(8))", random(20)))
            case 1:
                return .turnUpdated(turn("t\(random(8))", random(20), .completed))
            case 2, 3:
                let value = item("i\(random(12))", "t\(random(8))", random(20), 1 + random(4), "v\(random(9))")
                return random(2) == 0 ? .itemAdded(value) : .itemUpdated(value)
            case 4:
                var interaction = interactionTemplate
                (interaction.id, interaction.turn, interaction.state, interaction.rev) = (
                    "p\(random(5))", "t\(random(9))", random(2) == 0 ? .pending : .resolved, 1 + random(4)
                )
                return .interactionOpened(interaction)
            default:
                var input = inputTemplate
                (input.id, input.state, input.rev) = ("n\(random(5))", random(2) == 0 ? .queued : .delivered, 1 + random(4))
                return .inputUpdated(input)
            }
        }
        func unique<T: Equatable>(_ values: [T], id: (T) -> String, pos: (T) -> Int) -> [T] {
            var seen = Set<String>()
            let list = values.filter { seen.insert(id($0)).inserted }
            return random(5) > 0 ? list.sorted { pos($0) < pos($1) } : list
        }
        for _ in 0..<1500 {
            var start = try EngineTests.snapshot()
            start.cursor = Cursor(epoch: 1, seq: 0)
            start.turns = unique((0..<random(6)).map { _ in turn("t\(random(8))", random(20)) }, id: \.id, pos: \.pos)
            start.items = unique((0..<random(8)).map { _ in item("i\(random(12))", "t\(random(8))", random(20), 1 + random(3), "v") }, id: \.id, pos: \.pos)
            var draft = SnapshotDraft(start)
            var expected = start
            for seq in 1...20 {
                let envelope = EventEnvelope(session: "s1", epoch: 1, seq: seq, event: event())
                let given = draft.snapshot
                guard case .applied = draft.apply(envelope) else {
                    Issue.record("not applied")
                    return
                }
                expected = EngineTests.reduceSlowly(expected, envelope.event)
                expected.cursor = Cursor(epoch: 1, seq: seq)
                #expect(draft.snapshot == expected)
                // A snapshot given out before is never changed afterwards.
                #expect(given.cursor.seq == seq - 1)
                #expect(given.applying(envelope) == .applied(expected))
            }
        }
    }

    @Test func initializeSendsCapabilitiesOnlyWhenThereAreSome() throws {
        var plain = ClientEngine()
        guard case .send(let bytes, _)? = plain.initialize(client: ClientInfo(name: "atrium")).first else {
            Issue.record("nothing sent")
            return
        }
        let request = ClientCaseRunner.framesJSON(bytes)[0]?["json"]
        #expect(request?["params"] == ["protocol_versions": ["draft"], "client": ["name": "atrium"]])
        var streaming = ClientEngine(configuration: ClientConfiguration(capabilities: ["stream.delta@1": [:]]))
        guard case .send(let more, _)? = streaming.initialize(client: ClientInfo(name: "atrium")).first else {
            Issue.record("nothing sent")
            return
        }
        #expect(ClientCaseRunner.framesJSON(more)[0]?["json"]?["params"]?["capabilities"] == ["stream.delta@1": [:]])
    }

    @Test func initializeResultIsKept() throws {
        var engine = ClientEngine()
        _ = engine.initialize(client: ClientInfo(name: "atrium"))
        let reply = Frame(
            kind: .rpc,
            payload: Data(
                #"""
                {"jsonrpc":"2.0","id":1,"result":{"protocol_version":"draft","server":{"name":"b"},"connection":{"id":"c1"},
                 "limits":{"max_frame_payload":16777216,"max_input_bytes":262144,"ping_interval_ms":25000,"ping_timeout_ms":60000,"max_ext_bytes":16384}}}
                """#.utf8
            )
        ).encoded
        let outputs = engine.receive(reply)
        #expect(outputs.count == 1)
        #expect(engine.initialized?.connection.id == "c1")
        #expect(engine.initialized?.capabilities.isEmpty == true)
    }

    @Test func extensionRequestsAreAnsweredAndTimeOut() throws {
        var engine = ClientEngine(configuration: ClientConfiguration(requestTimeoutMs: 100))
        let sent = engine.request(method: "_atrium/pin", params: ["session": "s1"])
        guard case .send(_, let id)? = sent.first else {
            Issue.record("nothing sent")
            return
        }
        #expect(id == 1)
        #expect(engine.pendingRequestCount == 1)
        #expect(engine.tick(nowMs: 99).isEmpty)
        #expect(engine.tick(nowMs: 100) == [.timedOut(request: 1)])
        #expect(engine.tick(nowMs: 50).isEmpty)  // the clock never goes back
        let late = Frame(kind: .rpc, payload: Data(#"{"jsonrpc":"2.0","id":1,"result":{}}"#.utf8)).encoded
        #expect(engine.receive(late).isEmpty)
    }

    @Test func extensionNotificationsAndHostsChangedAreSurfaced() throws {
        var engine = ClientEngine()
        let hostJSON =
            #"{"jsonrpc":"2.0","method":"hosts/changed","params":{"host":{"host":{"id":"h1","name":"Box"},"status":"connected","mirror":true,"capabilities":{}}}}"#
        let hostOut = engine.receive(Frame(kind: .rpc, payload: Data(hostJSON.utf8)).encoded)
        #expect(hostOut == [.hostChanged(HostInfo(host: Host(id: "h1", name: "Box"), status: .connected, capabilities: Capabilities(), mirror: true))])

        let extJSON = #"{"jsonrpc":"2.0","method":"_atrium/fs/changed","params":{"watch":"w1","paths":["/a"]}}"#
        let extOut = engine.receive(Frame(kind: .rpc, payload: Data(extJSON.utf8)).encoded)
        #expect(extOut == [.notification(method: "_atrium/fs/changed", params: ["watch": "w1", "paths": ["/a"]])])

        let noParamsJSON = #"{"jsonrpc":"2.0","method":"_atrium/ping"}"#
        #expect(engine.receive(Frame(kind: .rpc, payload: Data(noParamsJSON.utf8)).encoded) == [.notification(method: "_atrium/ping", params: nil)])

        // Non-extension unknown notifications and malformed extension names stay ignored.
        for ignored in [#"{"jsonrpc":"2.0","method":"future/event","params":{}}"#, #"{"jsonrpc":"2.0","method":"_BAD/event","params":{}}"#] {
            #expect(engine.receive(Frame(kind: .rpc, payload: Data(ignored.utf8)).encoded).isEmpty)
        }
    }

    @Test func pingIsAnsweredWhateverTheId() throws {
        var engine = ClientEngine()
        let ping = Frame(kind: .rpc, payload: Data(#"{"jsonrpc":"2.0","id":"p-7","method":"ping","params":{}}"#.utf8)).encoded
        guard case .send(let bytes, nil)? = engine.receive(ping).first else {
            Issue.record("no reply")
            return
        }
        #expect(ClientCaseRunner.framesJSON(bytes)[0]?["json"] == ["jsonrpc": "2.0", "id": "p-7", "result": [:]])
    }

    @Test func theListIsSortedByActivity() throws {
        var engine = ClientEngine()
        _ = engine.command(.sessionsList(SessionsListParams()))
        func summary(_ id: String, _ at: String) -> String {
            #"""
            {"id":"\#(id)","agent":{"id":"example","support":"supported"},"source":"terminal",
             "state":{"presence":"live","activity":"idle","since":"2026-01-01T00:00:00.000Z","fresh":true},
             "created_at":"2026-01-01T00:00:00.000Z","updated_at":"\#(at)","last_activity_at":"\#(at)",
             "pending_interactions":0,"pending_inputs":0,"read_only":false}
            """#
        }
        let list = #"""
            {"jsonrpc":"2.0","id":1,"result":{"cursor":{"epoch":1,"seq":0},"sessions":[
              \#(summary("a", "2026-01-01T00:00:01.000Z")),\#(summary("b", "2026-01-01T00:00:03.000Z")),
              \#(summary("c", "2026-01-01T00:00:01.000Z")),\#(summary("d", "2026-01-01T00:00:02.000Z"))]}}
            """#
        #expect(engine.receive(Frame(kind: .rpc, payload: Data(list.utf8)).encoded).first == .listChanged)
        #expect(engine.list.map(\.id) == ["b", "d", "a", "c"])
    }
}

@Suite struct TimestampTests {
    @Test func keepsTheTextAndParsesIt() throws {
        let stamp = try decode(Timestamp.self, #""2026-11-30T10:00:00.123Z""#)
        #expect(stamp.milliseconds == 1_796_032_800_123)
        #expect(try json(stamp) == "2026-11-30T10:00:00.123Z")
        let whole = try decode(Timestamp.self, #""2026-11-30T10:00:00Z""#)
        #expect(whole.milliseconds == 1_796_032_800_000)
        #expect(try json(whole) == "2026-11-30T10:00:00Z")
        #expect(Timestamp(rawValue: "2026-11-30T11:30:00.5+01:30").milliseconds == 1_796_032_800_500)
        #expect(Timestamp(rawValue: "2026-11-30T10:00:00.123456Z").milliseconds == 1_796_032_800_123)
    }

    @Test func writesMilliseconds() {
        #expect(Timestamp(milliseconds: 1_796_032_800_123).rawValue == "2026-11-30T10:00:00.123Z")
        #expect(Timestamp(milliseconds: 0).rawValue == "1970-01-01T00:00:00.000Z")
        #expect(Timestamp(milliseconds: -1).rawValue == "1969-12-31T23:59:59.999Z")
        #expect(Timestamp(Date(timeIntervalSince1970: 1_796_032_800.1239)).rawValue == "2026-11-30T10:00:00.123Z")
        let date = Date(timeIntervalSince1970: 951_782_400)  // 2000-02-29
        #expect(Timestamp(date).rawValue == "2000-02-29T00:00:00.000Z")
        #expect(Timestamp(date).date == date)
    }

    @Test func refusesWhatIsNotADateTime() {
        for text in ["", "2026-11-30", "2026-13-01T00:00:00Z", "2026-02-30T00:00:00Z", "2026-11-30T10:00:00", "2026-11-30T10:00:00.Z", "2026-11-30T25:00:00Z"] {
            #expect(Timestamp(rawValue: text).date == nil, "\(text)")
        }
    }

    @Test func ordersByTime() {
        #expect(!(Timestamp(rawValue: "2026-11-30T10:00:00.5Z") < Timestamp(rawValue: "2026-11-30T10:00:00.123+00:00")))
        #expect(Timestamp(rawValue: "2026-11-30T10:00:00Z") < Timestamp(rawValue: "2026-11-30T10:00:00.001Z"))
    }
}
