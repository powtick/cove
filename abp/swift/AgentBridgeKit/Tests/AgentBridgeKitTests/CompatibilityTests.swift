import AgentBridgeKit
import Foundation
import Testing

/// The compatibility rules of the generated types: unknown variants and values are kept, unknown
/// members are ignored, absent and `null` stay apart, defaults are filled in.
@Suite struct CompatibilityTests {
    @Test func unknownEventIsKeptVerbatim() throws {
        let text = #"{"type":"turn_paused","turn":"t1","why":{"by":"user"}}"#
        let event = try decode(Event.self, text)
        guard case .unknown(let value) = event else {
            Issue.record("decoded as \(event)")
            return
        }
        #expect(value == (try json(text)))
        #expect(event.type == "turn_paused")
        #expect(try json(event) == (try json(text)))
    }

    @Test func knownEventThatDoesNotDecodeIsKeptVerbatim() throws {
        // `item_added` without its item: zod keeps it as an unknown event, and so does Swift.
        let text = #"{"type":"item_added","note":1}"#
        let event = try decode(Event.self, text)
        #expect(event == .unknown(try json(text)))
        #expect(event.type == "item_added")
    }

    @Test func unknownItemBodyAndToolContentAreKept() throws {
        let body = try decode(ItemBody.self, #"{"type":"canvas","shapes":[1,2]}"#)
        #expect(body == .unknown(["type": "canvas", "shapes": [1, 2]]))
        let content = try decode(ToolContent.self, #"{"type":"chart","series":[]}"#)
        #expect(content == .unknown(["type": "chart", "series": []]))
    }

    @Test func unknownControllerKindIsKept() throws {
        let controller = try decode(Controller.self, #"{"kind":"shared","conns":["a","b"]}"#)
        #expect(controller.kind == "shared")
        #expect(try json(controller) == (try json(#"{"kind":"shared","conns":["a","b"]}"#)))
        #expect(try decode(Controller.self, #"{"kind":"client","conn":"c1"}"#) == .client(conn: "c1"))
    }

    @Test func closedUnionKeepsAnUnknownTag() throws {
        // The schema refuses an unknown input part; a client keeps it rather than failing the snapshot.
        let part = try decode(InputPart.self, #"{"type":"video","ref":"v1"}"#)
        #expect(part == .unknown(["type": "video", "ref": "v1"]))
        // A known tag that does not decode fails, as the schema says.
        #expect(throws: DecodingError.self) { try decode(InputPart.self, #"{"type":"image"}"#) }
    }

    @Test func unknownOpenEnumValueIsKept() throws {
        let kind = try decode(ToolKind.self, #""_atrium_deploy""#)
        #expect(kind.rawValue == "_atrium_deploy")
        #expect(!kind.isKnown)
        #expect(kind.normalized == .other)
        #expect(try json(kind) == "_atrium_deploy")
        #expect(ToolKind.webSearch.rawValue == "web_search")
        #expect(ToolKind.webSearch.isKnown)
        let state = try decode(InteractionState.self, #""snoozed""#)
        #expect(!state.isOpen)
    }

    @Test func closedEnumRefusesAnUnknownValue() throws {
        #expect(try decode(ResetReason.self, #""rewound""#) == .rewound)
        #expect(throws: DecodingError.self) { try decode(ResetReason.self, #""lost""#) }
    }

    @Test func unknownMembersAreIgnored() throws {
        let cursor = try decode(Cursor.self, #"{"epoch":2,"seq":5,"shard":"b"}"#)
        #expect(cursor == Cursor(epoch: 2, seq: 5))
        #expect(try json(cursor) == ["epoch": 2, "seq": 5])
    }

    @Test func catchAllObjectsKeepUnknownMembers() throws {
        let text = #"{"type":"future","a":1,"b":{"c":null}}"#
        let event = try decode(UnknownEvent.self, text)
        #expect(event.type == "future")
        #expect(event.extra == ["a": 1, "b": ["c": nil]])
        #expect(try json(event) == (try json(text)))
    }

    @Test func patchKeepsAbsentAndNullApart() throws {
        let absent = try decode(SessionPatch.self, #"{}"#)
        let cleared = try decode(SessionPatch.self, #"{"title":null}"#)
        let set = try decode(SessionPatch.self, #"{"title":"Refactor"}"#)
        #expect(absent.title == .absent)
        #expect(cleared.title == .null)
        #expect(set.title == .value("Refactor"))
        #expect(try json(absent) == [:])
        #expect(try json(cleared) == ["title": nil])
        #expect(try json(set) == ["title": "Refactor"])
    }

    @Test func applyingAPatch() throws {
        let session = try decode(
            Session.self,
            #"""
            {"id":"s1","agent":{"id":"example","support":"supported"},"source":"terminal","title":"Old",
             "state":{"presence":"live","activity":"idle","since":"2026-01-01T00:00:00.000Z","fresh":true},
             "created_at":"2026-01-01T00:00:00.000Z","updated_at":"2026-01-01T00:00:00.000Z",
             "last_activity_at":"2026-01-01T00:00:00.000Z","ext":{"_atrium":{"pinned":true},"_other":1}}
            """#
        )
        #expect(session.capabilities.isEmpty)  // the default
        let patch = try decode(
            SessionPatch.self,
            #"{"title":null,"resumable":true,"capabilities":{"session.prompt@1":{}},"ext":{"_other":null,"_new":2}}"#
        )
        let patched = session.applying(patch)
        #expect(patched.title == nil)
        #expect(patched.resumable == true)
        #expect(patched.capabilities.supports("session.prompt", major: 1))
        #expect(patched.ext == ["_atrium": ["pinned": true], "_new": 2])
        #expect(patched.agent == session.agent)
        #expect(session.applying(SessionPatch()) == session)
    }

    @Test func statusUpdatesMerge() throws {
        let first = try decode(SessionStatus.self, #"{"session":"s1","terminal_title":"vim","progress":40}"#)
        let update = try decode(SessionStatus.self, #"{"session":"s1","progress":null,"input_draft":true}"#)
        let merged = first.merging(update)
        #expect(merged.terminalTitle == .value("vim"))
        #expect(merged.progress == .absent)
        #expect(merged.inputDraft == .value(true))
    }

    @Test func defaultsAreFilledIn() throws {
        let call = try decode(ItemBody.self, #"{"type":"tool_call","call_id":"c","name":"Bash","kind":"execute","title":"Run","status":"running"}"#)
        guard case .toolCall(let body) = call else {
            Issue.record("decoded as \(call)")
            return
        }
        #expect(body.input == .null)
        #expect(try json(call)["input"] == .null)
        let options = try decode(Interaction.Subagent.self, #"{"id":"a"}"#)
        #expect(options.name == nil)
        let snapshot = try decode(
            ScreenSnapshot.self,
            #"{"cols":2,"rows":1,"lines":["ab"],"alt_screen":false}"#
        )
        #expect(snapshot.cursor == ScreenSnapshot.CursorPosition(row: 0, col: 0))
    }

    @Test func optionalJSONKeepsAnExplicitNull() throws {
        let field = try decode(FormField.self, #"{"id":"f","label":"F","type":"string","default":null}"#)
        #expect(field.default == .null)
        #expect(try json(field)["default"] == .null)
        let without = try decode(FormField.self, #"{"id":"f","label":"F","type":"string"}"#)
        #expect(without.default == nil)
        #expect(try json(without)["default"] == nil)
    }

    @Test func constraintsAreChecked() throws {
        #expect(throws: DecodingError.self) { try decode(EventEnvelope.self, #"{"session":"s","epoch":0,"seq":1,"event":{"type":"x"}}"#) }
        #expect(throws: DecodingError.self) { try decode(TerminalState.self, #"{"channel":70000,"cols":80,"rows":24,"controller":{"kind":"none"}}"#) }
        #expect(throws: DecodingError.self) { try decode(FirstInput.self, #"{"input_id":"i","parts":[]}"#) }
        #expect(throws: DecodingError.self) { try decode(SessionStatus.self, #"{"session":"s","progress":101}"#) }
        #expect(throws: DecodingError.self) { try decode(Cursor.self, #"{"epoch":1.5,"seq":0}"#) }
    }

    @Test func backgroundNotificationsMustBeVisible() throws {
        let item = #"""
            {"id":"i","turn":"t","pos":1,"rev":1,"actor":{"kind":"system"},"created_at":"2026-12-01T12:00:00Z",
            "source":{"decoder":"example","decoder_version":"1","channel":"transcript"},"final":true,"fallback":"done",
            "hidden":false,"body":{"type":"background_event","kind":"background","text":"done"}}
            """#
        #expect(try decode(Item.self, item).body.type == "background_event")
        let hidden = item.replacingOccurrences(of: "false", with: "true")
        #expect(throws: DecodingError.self) { try decode(Item.self, hidden) }
        #expect(try decode(Item.self, hidden.replacingOccurrences(of: "background_event", with: "future_event")).hidden == true)
    }

    @Test func taskOrderAndCompletenessAreIndependent() throws {
        let text = #"{"count":2,"tasks":[{"id":"a","kind":"shell"},{"id":"b","kind":"shell"}],"unordered":true}"#
        let state = try decode(BackgroundState.self, text)
        #expect(state.unordered == true)
        #expect(state.incomplete == nil)
        #expect(try json(state) == (try json(text)))
        #expect(try decode(BackgroundState.self, #"{"incomplete":true}"#).unordered == nil)
    }

    @Test func activeTasksExcludeKnownTerminalStatuses() throws {
        for status in ["completed", "failed", "cancelled"] {
            let invalid = #"{"tasks":[{"id":"a","kind":"shell"},{"id":"b","kind":"shell","status":"\#(status)"}]}"#
            #expect(throws: DecodingError.self) { try decode(BackgroundState.self, invalid) }
        }
        let tasks = #"{"tasks":[{"id":"a","kind":"shell"},{"id":"b","kind":"shell","status":"_future.active"}]}"#
        #expect(try decode(BackgroundState.self, tasks).tasks?.last?.status?.rawValue == "_future.active")
    }

    @Test func publicEndedTaskLimitMatchesDecoding() throws {
        let limit = BackgroundState.maxEndedTasks
        func state(_ count: Int) throws -> BackgroundState {
            let tasks = (0..<count).map { #"{"id":"\#($0)","kind":"shell","status":"completed"}"# }
            return try decode(BackgroundState.self, #"{"ended":[\#(tasks.joined(separator: ","))]}"#)
        }
        #expect(try state(limit).ended?.count == limit)
        #expect(throws: DecodingError.self) { try state(limit + 1) }
    }

    @Test func endedTasksRequireAStatusOtherThanRunning() throws {
        #expect(throws: DecodingError.self) { try decode(BackgroundState.self, #"{"ended":[{"id":"a","kind":"shell"}]}"#) }
        #expect(throws: DecodingError.self) { try decode(BackgroundState.self, #"{"ended":[{"id":"a","kind":"shell","status":"running"}]}"#) }
        let ended = #"{"ended":[{"id":"a","kind":"shell","status":"_future.done"}]}"#
        #expect(try decode(BackgroundState.self, ended).ended?.first?.status?.rawValue == "_future.done")
    }

    @Test func backgroundStopHasExactlyOneTarget() throws {
        #expect(try decode(SessionBackgroundStopParams.self, #"{"session":"s","task":"t"}"#).task == "t")
        #expect(try decode(SessionBackgroundStopParams.self, #"{"session":"s","all":true}"#).all == true)
        for invalid in [#"{"session":"s"}"#, #"{"session":"s","all":false}"#, #"{"session":"s","task":"t","all":true}"#] {
            #expect(throws: DecodingError.self) { try decode(SessionBackgroundStopParams.self, invalid) }
        }
    }

    @Test func bytesAreBase64() throws {
        let entry = try decode(TermEntry.self, #"{"seq":1,"at_ms":0,"kind":"output","bytes":"AAEC/w=="}"#)
        guard case .output(let output) = entry else {
            Issue.record("decoded as \(entry)")
            return
        }
        #expect(output.bytes == Data([0, 1, 2, 255]))
        #expect(throws: DecodingError.self) { try decode(TermEntry.self, #"{"seq":1,"at_ms":0,"kind":"output","bytes":"!!"}"#) }
    }

    @Test func capabilitiesDropMalformedEntries() throws {
        let capabilities = try decode(
            Capabilities.self,
            #"{"session.prompt@1":{},"bad key":{},"session.status@0":{},"x.y@2":3,"_atrium.pin@1":{"max":2}}"#
        )
        #expect(capabilities.keys == ["_atrium.pin@1", "session.prompt@1"])
        #expect(capabilities["_atrium.pin@1"] == ["max": 2])
        #expect(CapabilityKey("session.steering@1")?.id == "session.steering")
        #expect(CapabilityKey("Session@1") == nil)
        #expect(CapabilityKey("a..b@1") == nil)
        #expect(CapabilityKey("a@4294967296") == nil)
    }

    @Test func commandsEncodeAsMethodAndParams() throws {
        let command = Command.sessionSubscribe(SubscribeParams(session: "s1", after: Cursor(epoch: 1, seq: 4)))
        #expect(command.method == "session/subscribe")
        #expect(try json(command) == ["method": "session/subscribe", "params": ["session": "s1", "after": ["epoch": 1, "seq": 4]]])
        let prompt = Command.sessionPrompt(SessionPromptParams(session: "s1", inputID: "i1", parts: [.text("hi"), .file(path: "a.ts")]))
        #expect(try json(prompt)["params"]?["parts"] == [["type": "text", "text": "hi"], ["type": "file", "path": "a.ts"]])
    }
}
