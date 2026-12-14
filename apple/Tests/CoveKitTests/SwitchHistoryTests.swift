import AgentBridgeKit
import Foundation
import Testing

@testable import CoveKit

@MainActor
struct SwitchHistoryTests {
    private let switched = ServiceSwitchReceipt(
        id: "b", at: .init(rawValue: "2026-12-07T01:54:00.500Z"), inputID: "accepted",
        target: .init(service: "s", model: "demo", effort: "high"), outcome: .switched)
    private let failed = ServiceSwitchReceipt(
        id: "a", at: .init(rawValue: "2026-12-07T01:00:00Z"), inputID: "never-delivered",
        target: .init(service: "s", model: "one"), outcome: .failed, reason: .serviceRemoved)

    @Test func decodedFailureReasonDrivesTheHistoryLine() throws {
        let cases: [(ServiceSwitchReason, String)] = [
            (.serviceRemoved, "The model was removed"), (.notFound, "The model was removed"),
            (.hostUnreachable, "The device is offline"), (.agentUnavailable, "The agent is unavailable"),
            (.exitUnconfirmed, "Couldn’t confirm the agent stopped"), (.launchFailed, "The agent couldn’t start"),
            (.notResumable, "The agent couldn’t resume the session"),
        ]
        for (reason, sentence) in cases {
            var record = failed
            record.reason = reason
            let wire = try JSONValue(encoding: record)
            #expect(wire["reason"]?.stringValue == reason.rawValue)
            let decoded = try wire.decode(as: ServiceSwitchReceipt.self)
            let failure = SessionFailure(
                action: .changeSetting, reason: .switchRefused(target: "demo", previous: nil, cause: decoded.reason))
            #expect(failure.sentence.contains(sentence))
            #expect(!failure.sentence.contains(reason.rawValue))
        }
    }

    @Test func openPagesAndJoinsByMessageInputAcrossSnapshotAndHistory() async throws {
        var after = failed
        after.id = "c"
        after.inputID = "also-not-delivered"
        after.at = .init(rawValue: "2026-12-08T01:00:00Z")
        after.restored = .init(service: nil, model: "native", effort: "low")
        let stamp: Ext = ["_cove": .object(["service_switch": try JSONValue(encoding: switched)])]
        let h = await DetailHarness.connected(
            switchPages: [
                .init(items: [after, switched], next: "opaque"), .init(items: [failed]),
            ], stamp: stamp)
        let calls = await h.server.historyRequests
        #expect(calls.map { $0["session"] } == [.string("sess-1"), .string("sess-1")])
        #expect(calls.map { $0["after"] } == [nil, .string("opaque")])
        let d = h.detail
        #expect(d.switchedInputs.count == 1)
        #expect(d.switchedMessages["u-1"]?.label == "demo high")
        #expect(d.switchedMessages["u-1"]?.at == TimeFormatter.parseISO8601(switched.at.rawValue))
        #expect(d.switchFailures[nil]?.map(\.id) == ["a"])
        #expect(d.switchFailures["t-1"]?.map(\.id) == ["c"])
        #expect(d.switchFailures["t-1"]?.first?.failure.sentence.contains("native low") == true)
        #expect(d.switchFailures[nil]?.first?.failure.sentence.contains("Reverted") == false)
        await d.loadOlderHistory()
        #expect(d.switchFailures[nil] == nil)
        #expect(d.switchFailures["t-0"]?.map(\.id) == ["a"])
        #expect(d.switchFailures["t-1"]?.map(\.id) == ["c"])
        await h.client.disconnect()
    }

    @Test func stampAloneAndFreshSessionWithHistoryAloneAgree() async throws {
        let stamp: Ext = ["_cove": .object(["service_switch": try JSONValue(encoding: switched)])]
        let h = await DetailHarness.connected(stamp: stamp)
        let fromItem = try #require(h.detail.switchedMessages["u-1"])
        await h.client.disconnect()
        var missing = switched
        missing.id = "z"
        missing.inputID = "another-input"
        let reopened = await DetailHarness.connected(switchPages: [.init(items: [missing, switched])])
        #expect(reopened.detail.switchedMessages == ["u-1": fromItem])
        await reopened.client.disconnect()
    }

    @Test func pendingClearRefreshOnlyThisSessionWithoutEditingItsDraft() async throws {
        let h = try await MenuHarness.connected()
        let detail = h.detail
        detail.draftText = "other device draft"
        let op = CoveOps.sessionSwitchHistory.name
        try await h.server.reply(op, with: SessionSwitchHistoryResult(items: [failed]))
        var pending = h.row
        pending.pendingSwitch = switched.target
        for (i, row) in [pending, h.row, h.row].enumerated() {
            let event = ChangedParams.sessions(.init(cursor: Cursor(epoch: 1, seq: i + 1), upserts: [row]))
            h.domain.apply(event)
            await detail.handleEvent(.topicChanged(event))
        }
        #expect(await h.server.calls[op]?.count == 1)
        #expect(detail.switchFailures[nil]?.map(\.id) == ["a"])
        #expect(detail.draftText == "other device draft" && detail.failure == nil)
    }

    @Test func reconnectRefreshesAnOpenSessionWithoutDuplicatingTheLastPage() async throws {
        let h = await DetailHarness.connected(switchPages: [.init(items: [failed])])
        await h.server.setHistory([.init(items: [switched, failed])])
        let hello = try #require(h.domainModel.hello)
        await h.detail.handleEvent(.connected(hello))
        #expect(await h.server.historyRequests.count == 2)
        #expect(h.detail.switchedMessages["u-1"]?.label == "demo high")
        #expect(h.detail.switchFailures[nil]?.map(\.id) == ["a"])
        await h.client.disconnect()
    }
}
