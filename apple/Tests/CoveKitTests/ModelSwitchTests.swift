import AgentBridgeKit
import Foundation
import Testing

@testable import CoveKit

@Suite("Session model change", .timeLimit(.minutes(1))) @MainActor
struct ModelSwitchTests {
    private var config: ComposerConfig {
        ComposerConfig(options: [
            SessionConfigOption(
                id: "model", category: .model, label: "Model", value: "native",
                choices: [.init(value: "other", label: "Other")], settable: true),
            SessionConfigOption(
                id: "effort", category: .effort, label: "Effort", value: "low",
                choices: [.init(value: "low", label: "Low")], settable: true),
        ])
    }

    @Test func subscriptionUsesNativeConfigOnly() async throws {
        let h = try await MenuHarness.connected()
        try await h.load()
        h.detail.composerConfig = config
        try await h.server.reply("session/set_config", with: JSONValue.object([:]))
        try await h.server.reply("session/set_config", with: JSONValue.object([:]))
        await h.detail.setModel(ModelSelection(service: nil, model: "other", effort: "medium"))
        let changes = try #require(await h.server.calls["session/set_config"])
        #expect(changes.map { $0["id"] } == [.string("model"), .string("effort")])
        #expect(changes.map { $0["value"] } == [.string("other"), .string("medium")])
        #expect(await h.server.calls[CoveOps.sessionSwitchService.name] == nil)
        #expect(h.detail.pendingModel == nil && h.detail.failure == nil)
    }

    @Test func promptWaitsForSwitchAndMarksOnlyTheAcceptedInput() async throws {
        let h = try await MenuHarness.connected()
        try await h.load()
        try await h.pick(h.choice)
        h.detail.draftText = "  hello  "
        h.detail.attachments = [h.photo]
        h.detail.currentRunID = "previous-run"
        await h.stampPrompt()
        await h.server.pausePrompt()
        let send = Task { await h.detail.sendCurrentDraft() }
        while await h.server.calls["session/prompt"] == nil {
            try Task.checkCancellation()
            await Task.yield()
        }
        #expect(h.detail.switchingTo == h.choice && !h.detail.canSubmitModel)
        #expect(h.detail.draftText == "  hello  " && h.detail.attachments == [h.photo])
        #expect(h.detail.sendingMessages.isEmpty && h.detail.switchedInputs.isEmpty)
        await h.detail.sendCurrentDraft()
        var next = h.row
        next.service = h.provider.id
        next.summary.ext = ["_cove": .object(["model": .string(h.choice.model), "effort": .string("high")])]
        h.domain.apply(.sessions(.init(cursor: Cursor(epoch: 1, seq: 2), upserts: [next])))
        await h.server.acceptPrompt()
        await send.value
        let prompts = try #require(await h.server.calls["session/prompt"])
        let id = try #require(prompts.first?["input_id"]?.stringValue)
        #expect(prompts.count == 1 && prompts.first?["expected_run"] == nil)
        #expect(prompts.first?["parts"]?.arrayValue?.last?["type"] == .string("attachment"))
        #expect(h.detail.switchingTo == nil && h.detail.selectedModel == h.choice)
        #expect(h.detail.draftText.isEmpty && h.detail.attachments.isEmpty)
        #expect(h.detail.switchedInputs[id]?.label == "team/demo high")
        #expect(h.detail.sendingMessages.first { $0.id == id }?.attachments.first?.isImage == false)
    }

    @Test func delayedSessionsDeltaDoesNotSwitchTwiceOrChangeTheNextPhoto() async throws {
        let h = try await MenuHarness.connected()
        try await h.load()
        try await h.pick(h.choice)
        await h.stampPrompt()
        let accepted = InputReceipt(inputID: "delivered", state: .delivered, replayed: false)
        for text in ["first", "second"] {
            h.detail.draftText = text
            h.detail.attachments = [h.photo]
            if text == "second" { try await h.server.reply("session/prompt", with: accepted) }
            await h.detail.sendCurrentDraft()
            #expect(h.detail.pendingModel == nil)
            #expect(h.detail.selectedModel == h.choice)
        }
        let prompts = try #require(await h.server.calls["session/prompt"])
        let first = try #require(prompts.first?["input_id"]?.stringValue)
        #expect(prompts.count == 2)
        #expect(prompts.allSatisfy { $0["parts"]?.arrayValue?.last?["type"] == .string("attachment") })
        #expect(Array(h.detail.switchedInputs.keys) == [first])
        #expect(h.detail.switchedInputs[first]?.at == TimeFormatter.parseISO8601("2026-12-07T01:55:00.000Z"))

        var next = h.row
        next.service = h.provider.id
        next.summary.ext = ["_cove": .object(["model": .string("renamed")])]
        let change = ChangedParams.sessions(.init(cursor: Cursor(epoch: 1, seq: 2), upserts: [next]))
        h.domain.apply(change)
        await h.detail.handleEvent(.topicChanged(change))
        #expect(h.detail.selectedModel?.model == "renamed")
    }

    @Test func switchFailureEvenBeforeTheSessionRowPreservesTheOriginalDraft() async throws {
        let h = try await MenuHarness.connected()
        h.detail.draftText = "  hello  "
        h.detail.attachments = [h.photo]
        await h.server.reject("session/prompt", name: CoveErrorName.serviceSwitchFailed.rawValue)
        await h.detail.sendCurrentDraft()
        #expect(h.detail.draftText == "  hello  " && h.detail.attachments == [h.photo])
        #expect(h.detail.sendingMessages.isEmpty && h.detail.queuedInputs.isEmpty && h.detail.canSubmitModel)
        #expect(await h.server.calls[CoveOps.sessionSwitchHistory.name]?.count == 1)
    }

    @Test func refusedSwitchRestoresEditableOriginalWithoutAnUnsentBubble() async throws {
        let h = try await MenuHarness.connected()
        try await h.load()
        h.detail.composerConfig = config
        let previous = h.detail.selectedModel
        try await h.pick(h.choice)
        h.detail.draftText = "  hello  "
        h.detail.attachments = [h.photo]
        let reason = ServiceSwitchReason.serviceRemoved
        await h.server.reject(
            "session/prompt", name: CoveErrorName.serviceSwitchFailed.rawValue, reason: reason.rawValue)
        await h.detail.sendCurrentDraft()
        #expect(h.detail.pendingModel == nil && h.detail.selectedModel == previous)
        #expect(h.detail.switchingTo == nil && h.detail.canSubmitModel)
        #expect(h.detail.draftText == "  hello  " && h.detail.modelAttachments == [h.photo])
        #expect(h.detail.switchedInputs.isEmpty && h.detail.sendingMessages.isEmpty)
        #expect(!h.detail.awaitingResend && h.detail.queuedInputs.isEmpty)
        let error = try #require(h.detail.failure)
        #expect(error.reason == .switchRefused(target: "team/demo high", previous: nil, cause: reason))
        #expect(
            !error.sentence.contains("native low") && !error.sentence.contains("Reverted")
                && error.sentence.contains("team/demo high"))
        #expect(!error.details.contains("private"))
        let inputID = try #require(await h.server.calls["session/prompt"]?.first?["input_id"]?.stringValue)
        let receipt = ServiceSwitchReceipt(
            id: "late", at: .init(rawValue: "2026-12-07T01:55:00Z"), inputID: inputID,
            target: .init(service: h.choice.service, model: h.choice.model, effort: h.choice.effort),
            outcome: .failed, reason: reason, restored: .init(service: nil, model: "native", effort: "low"))
        try await h.server.reply(CoveOps.sessionSwitchHistory.name, with: SessionSwitchHistoryResult(items: [receipt]))
        await h.detail.refreshSwitchHistory()
        #expect(h.detail.failure == nil)
        let failures = h.detail.switchFailures[nil] ?? []
        #expect(failures.map(\.id) == ["late"])
        #expect(
            failures.first?.failure.reason
                == .switchRefused(target: "team/demo high", previous: "native low", cause: reason))
        #expect(h.detail.draftText == "  hello  " && h.detail.attachments == [h.photo])
        await h.stampPrompt()
        await h.detail.sendCurrentDraft()
        let prompts = try #require(await h.server.calls["session/prompt"])
        #expect(prompts.count == 2 && prompts[0]["input_id"] != prompts[1]["input_id"])
        let id = try #require(prompts.last?["input_id"]?.stringValue)
        #expect(h.detail.switchedInputs[id]?.label == "team/demo high")
    }
}
