import AgentBridgeKit
import Foundation
import Testing

@testable import CoveKit

@Suite("Who sent a message")
struct MessageOriginTests {
    @Test func eventDeliveryRequiresAReceipt() {
        let card: JSONValue = .object([
            "id": .string("e"), "plugin": .string("p"), "name": .string("Mail"), "title": .string("Invoice"),
            "at": .string("2026-12-11T01:00:00Z"),
        ])
        let delivery: JSONValue = .object(["text": .string(""), "cards": .array([card])])
        #expect(EventDelivery(["delivery": delivery]) == nil)
        let receipt = EventDelivery(["_cove": .object(["delivery": delivery])])
        #expect(receipt?.text == "")
        #expect(receipt?.events.first?.title == "Invoice")
        #expect(receipt?.preview == "Invoice")
    }

    private func project(withPeer: Bool = false, bodies: [ItemBody] = [], status: TurnStatus = .completed)
        -> ProjectedSessionDetail
    {
        let ts = Timestamp(rawValue: "2026-12-11T01:00:00.000Z")
        let source = ItemSource(decoder: "mock", decoderVersion: "1", channel: "transcript")
        func message(_ id: String, from device: String) -> Item {
            Item(
                id: id, turn: "t-1", pos: id == "u-1" ? 1 : 2, rev: 1, actor: Actor(kind: .user), createdAt: ts,
                final: true, fallback: "hi", body: .userMessage(ItemBody.UserMessage(text: "hi", origin: .client)),
                source: source, ext: ["_cove": .object(["from": .object(["device": .string(device)])])])
        }
        let session = Session(
            id: "s-1", host: Host(id: "dev-mac", name: "Mac mini"),
            agent: AgentInfo(id: "a", name: "Agent", support: .supported), source: .terminal,
            workspace: Workspace(id: "ws", name: "cove", branch: "main"), title: "t",
            state: SessionState(presence: .live, activity: .idle, since: ts, fresh: true),
            capabilities: Capabilities([:]), createdAt: ts, updatedAt: ts, lastActivityAt: ts)
        let peer = CoveSession(
            summary: SessionSummary(
                id: "peer", agent: session.agent, source: .terminal, title: "Review",
                state: session.state, createdAt: ts, updatedAt: ts, lastActivityAt: ts,
                pendingInteractions: 0, pendingInputs: 0, readOnly: false),
            device: "dev-mac", createdBy: .agent(session: session.id), branchGone: false, openedAt: ts, archivedAt: ts)
        let snapshot = SessionSnapshot(
            session: session, cursor: Cursor(epoch: 1, seq: 2),
            turns: [Turn(id: "t-1", pos: 1, initiator: Actor(kind: .user), status: status, startedAt: ts)],
            items: [
                message("u-1", from: "dev-phone"), message("u-2", from: "dev-mac"),
            ]
                + bodies.enumerated().map { i, body in
                    Item(
                        id: "a-\(i)", turn: "t-1", pos: 3 + i, rev: 1, actor: Actor(kind: .agent), createdAt: ts,
                        final: true, fallback: "", body: body, source: source)
                },
            interactions: [], inputs: [], hasMoreBefore: false)
        let peers = SessionPeerIndex(withPeer ? ["peer": peer] : [:])
        let devices = ["dev-phone": "iPhone", "dev-mac": "Mac mini"]
        return SessionProjector.project(
            domainID: "d", sessionID: "s-1", snapshot: snapshot, coveSession: nil, status: nil, streamedTexts: [:],
            deviceName: "Mac mini", deviceOnline: true, domainReachable: true,
            sessionTitles: peers.titles, deviceNames: devices,
            creations: peers.creations(by: session.id, devices: devices), localDeviceID: "dev-phone")
    }

    @MainActor @Test func launchChoicesFollowTheHostSnapshot() throws {
        let fixture = try MockHubFixture.loadDefault()
        let domain = DomainModel(record: try fixture.makeDomainRecord())
        var host = try #require(fixture.hosts.first)
        var device = try #require(fixture.devices.first { $0.node != nil })
        device.node?.hostID = host.host.id
        domain.replaceDevices([device], cursor: nil)
        domain.replaceHosts([host])
        let agent = try #require(
            SessionWorkspaceService.extractAgents(hostInfo: host, nodeAgents: []).first {
                !$0.launchConfig.isEmpty
            })
        #expect(domain.launchOptions(deviceID: device.id, agentID: agent.id) == agent.launchConfig)
        host.capabilities = nil
        domain.apply(.hostChanged(host))
        #expect(domain.launchOptions(deviceID: device.id, agentID: agent.id).isEmpty)
        domain.replaceHosts(fixture.hosts)
        #expect(domain.launchOptions(deviceID: device.id, agentID: agent.id) == agent.launchConfig)
    }

    @MainActor @Test func sessionChangesInvalidateCreatorsAndTitlesTogether() throws {
        let fixture = try MockHubFixture.loadDefault()
        let domain = DomainModel(record: try fixture.makeDomainRecord())
        var child = try #require(fixture.sessions.first)
        child.createdBy = .agent(session: "first")
        child.summary.title = "Child"
        var sibling = child
        sibling.summary.id = "zz"
        child.summary.id = "aa"
        domain.replaceSessions([sibling, child], cursor: nil)
        let peers = domain.peers
        #expect(peers.creations(by: "first", devices: [:]).map(\.peer.id) == ["aa", "zz"])
        #expect(peers.creations(by: "other", devices: [:]).isEmpty)
        child.createdBy = .agent(session: "other")
        child.summary.title = "Renamed"
        domain.replaceSessions([child], cursor: nil)
        #expect(domain.peers.creations(by: "first", devices: [:]).isEmpty)
        let created = domain.peers.creations(by: "other", devices: [child.device: "Mac"])
        #expect(created.first?.peer.title == "Renamed")
        #expect(created.first?.device == "Mac")
        #expect(domain.peers.titles["zz"] == nil)
    }

    @Test func archivedCreationAppearsOnceInTheTurn() throws {
        let items = try #require(project(withPeer: true).turns.first).items
        let made = items.compactMap { item -> SessionCreation? in
            if case .created(let row) = item { return row }
            return nil
        }
        #expect(made.map(\.peer.title) == ["Review"])
        #expect(made.first?.device == "Mac mini")
        #expect(made.first?.peer.id == "peer")
    }

    @Test func onlyUnwrapTheMatchingOuterEnvelope() {
        let ext: Ext = ["_cove": .object(["from": .object(["kind": .string("agent"), "session": .string("s1")])])]
        let text = "<cove from=\"s1\" name=\"A &amp; B\">test</cove>&lt;\n</cove>"
        #expect(SessionProjector.letterText(text, ext: ext) == "test</cove>&lt;\n")
        #expect(SessionProjector.letterText(text, ext: nil) == text)
        let mismatch = "<cove from=\"s2\">hi</cove>"
        #expect(SessionProjector.letterText(mismatch, ext: ext) == mismatch)
        let origin = SessionProjector.projectOrigin(
            message: .init(text: text, origin: .client), ext: ext,
            sessionTitles: ["s1": "Review"], taskNames: [:], deviceNames: [:], localDeviceID: nil)
        #expect(origin == .agent(sessionID: "s1", label: "Review"))
    }

    @Test func titleMenuNamesTheAgentAndSession() {
        #expect(project().header.spokenTitle == "Agent · t")
    }

    @Test func onlyCommentaryFoldsAndUnmarkedRepliesArePreserved() throws {
        let messages: [ItemBody.AgentMessage] = [
            .init(text: "Checking", phase: .commentary), .init(text: "Done", phase: .final),
            .init(text: "No response requested."), .init(text: "Other", phase: .init(rawValue: "_new")),
        ]
        let items = try #require(project(bodies: messages.map(ItemBody.agentMessage)).turns.first).items
        #expect(
            Array(items.suffix(4)) == [
                .commentary(id: "a-0", text: "Checking", isStreaming: false),
                .agentMessage(id: "a-1", text: "Done", isStreaming: false),
                .agentMessage(id: "a-2", text: "No response requested.", isStreaming: false),
                .agentMessage(id: "a-3", text: "Other", isStreaming: false),
            ])
    }

    @Test func hiddenReasoningKeepsItsDuration() {
        let result = project(bodies: [.reasoning(.init(summary: false, redacted: true, durationMs: 4200))])
        #expect(
            result.turns.first?.items.last
                == .reasoning(
                    id: "a-0", text: "", isSummary: false, durationMs: 4200, isStreaming: false,
                    startedAtISO: "2026-12-11T01:00:00.000Z"))
    }

    @Test func onlyBodyTextSplitsGroupsAndEveryKindOfThinkingJoinsThem() throws {
        let sample = #"""
            [
              {"type":"tool_call","call_id":"c1","name":"Read","title":"Read a.swift","kind":"read",
               "status":"completed","input":{}},
              {"type":"agent_message","phase":"commentary","text":"Checking the tests."},
              {"type":"reasoning","summary":true,"text":"Reading b.swift next","duration_ms":1000},
              {"type":"reasoning","summary":false,"text":"Weighing two ways","duration_ms":2000},
              {"type":"reasoning","summary":false,"redacted":true,"duration_ms":3000}
            ]
            """#
        let bodies = try JSONDecoder().decode([ItemBody].self, from: Data(sample.utf8))
        let blocks = try #require(project(bodies: bodies).turns.first?.stepGroups().blocks["a-0"])
        try #require(blocks.map(\.id) == ["group-a-0", "a-1", "group-a-2"])
        guard case .group(let group) = blocks[2] else { return }
        let thoughts = group.steps.compactMap { step -> String? in
            guard case .thinking(_, let text, let isSummary, let durationMs, _, _) = step else { return nil }
            return "\(isSummary ? "summary" : "full") \(durationMs ?? 0) \(text)"
        }
        // The row reads its kind from these: a summary shows its text, full thinking opens, no text is only a length.
        #expect(thoughts == ["summary 1000 Reading b.swift next", "full 2000 Weighing two ways", "full 3000 "])
        #expect(group.summary.all.thoughts == 3)
    }

    @Test func commentaryAndToolsKeepTheirPositionsAcrossReplies() throws {
        let sample = #"""
            [
              {"type":"agent_message","phase":"commentary","text":"I will check the tests."},
              {"type":"reasoning","summary":true,"redacted":true,"duration_ms":12000},
              {"type":"tool_call","call_id":"c1","name":"Bash","title":"Run bun test","kind":"execute",
               "status":"completed","input":{"command":"bun test"}},
              {"type":"agent_message","phase":"commentary","text":"The checks have completed."},
              {"type":"agent_message","phase":"final","text":"All tests passed."}
            ]
            """#
        let bodies = try JSONDecoder().decode([ItemBody].self, from: Data(sample.utf8))
        let turn = try #require(project(bodies: bodies).turns.first)
        let steps = turn.stepGroups()
        #expect(steps.firstID == "a-0")
        let group = try #require(steps.groups["a-0"])
        try #require(group.map(\.id) == ["a-0", "a-1", "a-2", "a-3"])
        #expect(group[0] == .commentary(id: "a-0", text: "I will check the tests.", streaming: false))
        #expect(
            group[1]
                == .thinking(
                    id: "a-1", text: "", isSummary: true, durationMs: 12_000, streaming: false,
                    startedAtISO: "2026-12-11T01:00:00.000Z"))
        #expect(group[3] == .commentary(id: "a-3", text: "The checks have completed.", streaming: false))
        #expect(turn.items.last == .agentMessage(id: "a-4", text: "All tests passed.", isStreaming: false))

        let interleaved = [0, 2, 3, 2, 4, 2].map { bodies[$0] }
        let split = try #require(project(bodies: interleaved).turns.first).stepGroups()
        #expect(split.groups["a-0"]?.map(\.id) == ["a-0", "a-1", "a-2", "a-3"])
        #expect(split.groups["a-5"]?.map(\.id) == ["a-5"])
        #expect(split.groups.count == 2)
    }

    @Test func chronologicalStepsNeverBatchAndFailedToolsFoldOnCompletion() throws {
        func call(_ kind: ToolKind = .read, _ status: ToolStatus = .completed) -> ItemBody {
            .toolCall(
                .init(
                    callID: "x", name: "Tool", kind: kind, title: "Tool", status: status,
                    input: .object(["path": .string("/doc/api.md"), "command": .string("bun test\nnext")])))
        }
        let message = try JSONDecoder().decode(
            ItemBody.self, from: Data(#"{"type":"agent_message","phase":"commentary","text":"Checking."}"#.utf8))
        let bodies =
            Array(repeating: call(), count: 6) + [message, call(), call(), call(.read, .failed), call(.read, .pending)]
        let groups = try #require(project(bodies: bodies).turns.first).stepGroups()
        // Only pending/waiting tool calls stay visible outside a folded turn; failed tools fold with the rest.
        #expect(groups.exceptions.map(\.id) == ["a-10"])
        let steps = try #require(groups.groups["a-0"])
        // Every call keeps its own row without batching (11 rows total).
        #expect(steps.map(\.id) == (0..<11).map { "a-\($0)" })
        let kinds: [ToolKind] = [.search, .webSearch, .fetch, .execute, .edit, .think]
        let mixed = kinds.flatMap { [call($0), call($0)] }
        let turn = try #require(project(bodies: mixed + [call(.read, .running)], status: .running).turns.first)
        #expect(turn.isTerminal == false)
        #expect(turn.activity?.object == "api.md")
        // Running calls stay in place in the chronological stream (never hidden).
        #expect(turn.stepGroups(live: true).groups["a-0"]?.count == 13)
        #expect(turn.stepGroups().groups["a-0"]?.count == 13)
        #expect(turn.hasInlineRunningWork == true)
        #expect(
            project(bodies: [call(.execute, .running)], status: .running).turns.first?.activity?.object == "bun test")
        #expect(project(bodies: bodies).turns.first?.activity == nil)
    }

    @Test func unphasedMessagesFoldMidTurnNarrationWhileKeepingTrailingParagraphsAndAsyncMessagesOutside() throws {
        func msg(
            _ text: String, delivery: ItemBody.AgentMessage.Delivery? = nil, phase: ItemBody.AgentMessage.Phase? = nil
        ) -> ItemBody {
            .agentMessage(.init(text: text, delivery: delivery, phase: phase))
        }
        let tool: ItemBody = .toolCall(
            .init(callID: "c1", name: "Read", kind: .read, title: "Read a.ts", status: .completed))
        let bodies: [ItemBody] = [
            msg("Checking a.ts."),
            tool,
            msg("Async update.", delivery: .async, phase: .final),
            msg("Now running checks."),
            tool,
            msg("First paragraph."),
            msg("Second paragraph."),
        ]
        let runningTurn = try #require(project(bodies: bodies, status: .running).turns.first)
        #expect(runningTurn.isTerminal == false)
        let turn = try #require(project(bodies: bodies, status: .completed).turns.first)
        #expect(turn.isTerminal == true)
        // Mid-turn unphased messages became .commentary, while async message and trailing paragraphs stay .agentMessage.
        let kinds = turn.items.dropFirst(2).map { item -> String in
            switch item {
            case .commentary: return "commentary"
            case .toolCall: return "tool"
            case .agentMessage: return "reply"
            case .asyncMessage: return "async"
            default: return "other"
            }
        }
        #expect(kinds == ["commentary", "tool", "async", "commentary", "tool", "reply", "reply"])
    }

    @Test func aDeviceIsNamedOnlyWhenItIsNotTheOneReading() throws {
        let origins = try #require(project().turns.first).items.compactMap { item -> TimelineMessageOrigin? in
            if case .userMessage(_, _, let origin, _, _, _) = item { return origin }
            return nil
        }
        #expect(origins == [.you(deviceName: nil), .you(deviceName: "Mac mini")])
    }
}
