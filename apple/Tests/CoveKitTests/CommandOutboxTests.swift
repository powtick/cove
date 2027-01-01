import AgentBridgeKit
import Foundation
import Testing

@testable import CoveKit

@Suite("Session commands and outbox", .timeLimit(.minutes(1))) @MainActor
struct CommandOutboxTests {
    private func advertise(_ commands: [SessionSlashCommand], in model: SessionDetailModel, device: String? = nil) {
        model.header = SessionHeaderProjection(
            sessionID: model.sessionID, domainID: model.domainID, title: "session",
            agentID: model.header.agentID, agentName: model.header.agentName, deviceID: device ?? model.header.deviceID,
            slashCommands: commands, capabilities: .init(canUseCommands: true))
    }

    @Test func movingTheHomeReturnsTheRefusedMessageToTheComposer() async throws {
        let h = try await MenuHarness.connected()
        try await h.load()
        let model = h.detail
        let method = "session/prompt"
        await h.server.pauseReply(to: method)
        try await h.server.reject(method, with: .init(name: "conflict", retryable: true, reason: "topic_moving"))
        model.draftText = "  Finish the export  "
        model.attachments = [h.photo]
        let sending = Task { await model.sendCurrentDraft() }
        while await h.server.calls[method] == nil {
            try Task.checkCancellation()
            await Task.yield()
        }
        model.draftText = "Keep this too"
        await h.server.releaseReply()
        await sending.value
        #expect(model.draftText == "  Finish the export  \nKeep this too")
        #expect(model.attachments.map(\.id) == [h.photo.id])
        #expect(model.sendingMessages.isEmpty && model.queuedInputs.isEmpty && !model.awaitingResend)
        let failure = try #require(model.failure)
        #expect(!failure.sentence.contains("topic_moving") && !failure.sentence.contains("conflict"))
        await model.sendCurrentDraft()
        #expect(await h.server.calls[method]?.count == 2)
    }

    @Test func refusedPromptDoesNotBlockThePromptThatSwitchesProviders() async throws {
        let h = try await MenuHarness.connected()
        try await h.load()
        let model = h.detail
        // Without a command catalog even an interactive command may go out as a prompt.
        await h.server.reject("session/prompt", name: "command_interactive")
        model.draftText = "/model"
        await model.sendCurrentDraft()
        let rejected = try #require(model.sendingMessages.first)
        #expect(rejected.failure?.reason == .commandInteractive)
        #expect(rejected.failure?.details.contains("command_interactive") == true)
        #expect(!model.canResend(rejected) && model.canDeleteUnsent(id: rejected.id))
        #expect(!model.awaitingResend)
        await model.resendUnsent(id: rejected.id)
        #expect(await h.server.calls["session/prompt"]?.count == 1)
        try await h.pick(h.choice)
        try #require(model.canSubmitModel)
        model.draftText = "continue"
        await h.stampPrompt()
        await h.server.pausePrompt()
        let send = Task { await model.sendCurrentDraft() }
        while await h.server.calls["session/prompt"]?.count == 1 {
            try Task.checkCancellation()
            await Task.yield()
        }
        #expect(model.switchingTo == h.choice)
        await h.server.acceptPrompt()
        await send.value
        let prompts = try #require(await h.server.calls["session/prompt"])
        let id = try #require(prompts.last?["input_id"]?.stringValue)
        #expect(prompts.count == 2 && id != rejected.id)
        #expect(prompts.last?["session"] == .string(model.sessionID))
        #expect(prompts.last?["parts"]?.arrayValue?.first?["text"] == .string("continue"))
        #expect(await h.server.calls[CoveOps.sessionSwitchService.name]?.count == 1)
        #expect(model.switchedInputs[id]?.label == "team/demo high")
        #expect(model.pendingModel == nil && model.switchingTo == nil && model.queuedInputs.isEmpty)
        #expect(model.sendingMessages.first?.failure == rejected.failure)
        model.deleteUnsent(id: rejected.id)
        #expect(!model.sendingMessages.contains { $0.id == rejected.id })
    }

    @Test func commandRefusalStaysOnTheCommandWithoutResend() async throws {
        let h = try await MenuHarness.connected()
        advertise([SessionSlashCommand(name: "compact")], in: h.detail)
        await h.server.reject("session/command", name: "command_unknown")
        h.detail.draftText = "/compact notes"
        await h.detail.sendCurrentDraft()
        let rejected = try #require(h.detail.sendingMessages.first)
        #expect(rejected.text == "/compact notes")
        #expect(rejected.failure?.reason == .commandUnknown)
        #expect(!h.detail.canResend(rejected) && !h.detail.awaitingResend)
        #expect(h.detail.failure == nil)
        let commands = try #require(await h.server.calls["session/command"])
        #expect(commands.count == 1 && commands.first?["args"] == .string("notes"))
        #expect(await h.server.calls["session/prompt"] == nil)
    }

    @Test func retryUsesTheOriginalCommandAndInputIDAfterAConfigRefresh() async throws {
        let h = try await MenuHarness.connected()
        let model = h.detail
        // An unflagged command with a familiar name is still an ordinary command.
        advertise([.init(name: "model")], in: model)
        try await h.server.reject("session/command", with: CoveErrorData(name: "host_unreachable", retryable: true))
        model.draftText = "/model other"
        await model.sendCurrentDraft()
        let failed = try #require(model.sendingMessages.first)
        #expect(model.awaitingResend && model.canResend(failed))
        #expect(model.commandMenu == nil)
        try await h.server.reply(
            "session/command", with: InputReceipt(inputID: failed.id, state: .delivered, replayed: false))
        await model.resendUnsent(id: failed.id)
        let commands = try #require(await h.server.calls["session/command"])
        #expect(commands.count == 2 && commands.first == commands.last)
        #expect(commands.first?["input_id"] == .string(failed.id))
        #expect(await h.server.calls["session/prompt"] == nil)
        #expect(!model.awaitingResend && model.sendingMessages.isEmpty)
    }

    @Test func refusalReleasesDeferredInputsButRetryableFailureKeepsItsID() async throws {
        let h = try await MenuHarness.connected()
        let model = h.detail
        model.isSending = true
        for text in ["first", "second"] {
            model.draftText = text
            await model.sendCurrentDraft()
        }
        model.isSending = false
        let ids = model.queuedInputs.map(\.id)
        try #require(ids.count == 2)
        // The time for automatic retries is over after one wait. InputRetryTests covers the attempts within it.
        var instant = ContinuousClock.now
        model.inputTime = InputRetryClock(
            now: { instant }, sleep: { _ in instant += .milliseconds(SharedConstants.inputRetryWindowMs) })
        try await h.server.reject("session/prompt", with: CoveErrorData(name: "forbidden", retryable: false))
        try await h.server.reject("session/prompt", with: CoveErrorData(name: "queue_full", retryable: true))
        await model.deliverHeldMessages()
        #expect(await h.server.calls["session/prompt"]?.map { $0["input_id"] } == ids.map { .string($0) })
        let first = try #require(model.sendingMessages.first { $0.id == ids[0] })
        let second = try #require(model.sendingMessages.first { $0.id == ids[1] })
        #expect(!model.canResend(first) && model.canResend(second) && model.awaitingResend)
        try await h.server.reply(
            "session/prompt", with: InputReceipt(inputID: second.id, state: .delivered, replayed: false))
        await model.resendUnsent(id: second.id)
        #expect(await h.server.calls["session/prompt"]?.last?["input_id"] == .string(second.id))
        #expect(!model.awaitingResend && model.queuedInputs.isEmpty)
    }

    @Test func modelCommandWaitsForTheMenuWithoutSendingOrSuggestingTheTerminal() async throws {
        let h = try await MenuHarness.connected()
        let model = h.detail
        let command = SessionSlashCommand(name: "model", interactive: true)
        // Start on a device without a cached subscription catalogue.
        advertise([command], in: model, device: "new-device")
        let empty = ComposerConfig(options: [])
        #expect(model.modelMenu.pickerState(fallback: empty) == .unavailable)
        await h.server.pauseMenuPage(after: "page-2")
        let loading = Task { try await h.load() }
        while !(await h.server.menuPagePaused) {
            try Task.checkCancellation()
            await Task.yield()
        }

        model.composerConfig = empty
        #expect(model.modelMenu.groups(fallback: empty).allSatisfy { $0.items.isEmpty })
        #expect(model.modelMenu.pickerState(fallback: empty) == .loading)
        model.draftText = "/model note"
        await model.sendCurrentDraft()
        #expect(model.commandMenu == nil && model.commandNotice == nil)
        #expect(model.draftText == "/model note")
        let fallback = SessionConfigOption(
            id: "model", category: .model, label: "Model", value: nil,
            choices: [.init(value: "raw", label: "Available")], settable: true)
        model.composerConfig = ComposerConfig(options: [fallback])
        model.selectCommand(command)
        #expect(model.commandMenu == nil && model.commandNotice == nil)
        #expect(model.draftText == "/model")

        await h.server.releaseMenuPage()
        try await loading.value
        #expect(model.modelMenu.pickerState(fallback: empty) == .ready)
        model.selectCommand(command)
        #expect(model.commandMenu == .model && model.draftText.isEmpty)
        #expect(await h.server.calls["session/command"] == nil)
        #expect(await h.server.calls["session/prompt"] == nil)
    }

    @Test func modelCommandOffersRetryAfterAnEmptyLoadFails() async throws {
        let h = try await MenuHarness.connected()
        let command = SessionSlashCommand(name: "effort", interactive: true)
        advertise([command], in: h.detail, device: "new-device")
        h.detail.composerConfig = ComposerConfig(options: [])
        await h.server.reject(CoveOps.modelMenu.name, name: CoveErrorName.hostUnreachable.rawValue)
        await h.server.reject(CoveOps.modelMenu.name, for: h.provider.id, name: CoveErrorName.serviceRemoved.rawValue)
        await h.detail.loadModelMenu()
        #expect(h.detail.modelMenu.failed)
        h.detail.selectCommand(command)
        #expect(h.detail.commandMenu == .model && h.detail.commandNotice == nil)
    }

    @Test func pendingServiceSwitchSendsOrdinarySlashInputAsAPrompt() async throws {
        let h = try await MenuHarness.connected()
        try await h.load()
        advertise([SessionSlashCommand(name: "compact")], in: h.detail)
        try await h.pick(h.choice)
        h.detail.draftText = "/compact notes"
        await h.stampPrompt()
        await h.detail.sendCurrentDraft()
        let prompts = try #require(await h.server.calls["session/prompt"])
        #expect(prompts.count == 1)
        #expect(prompts.first?["parts"]?.arrayValue?.first?["text"] == .string("/compact notes"))
        #expect(await h.server.calls["session/command"] == nil)
        #expect(h.detail.pendingModel == nil && h.detail.switchedInputs.count == 1)
    }

    @Test func interactiveSelectionAndTypedCommandsNeverSubmit() async throws {
        let h = try await MenuHarness.connected()
        try await h.load()
        let model = h.detail
        model.composerConfig = ComposerConfig(options: [
            .init(
                id: "options", category: .mode, label: "Mode", value: "ask",
                choices: [.init(value: "ask", label: "Ask")], settable: true)
        ])
        let mode = SessionSlashCommand(name: "permissions", interactive: true)
        let compact = SessionSlashCommand(name: "compact")
        advertise(
            [.init(name: "model", interactive: true), mode, .init(name: "help", interactive: true), compact], in: model)
        model.draftText = "/"
        #expect(model.matchingCommands.count == 4)
        model.draftText = "/per"
        #expect(model.matchingCommands == [mode])
        model.selectCommand(mode)
        #expect(model.commandMenu == .mode && model.draftText.isEmpty)
        model.commandMenu = nil
        model.attachments = [h.photo]
        model.draftText = " /model   note "
        await model.sendCurrentDraft()
        #expect(model.commandMenu == .model && model.draftText == "note")
        #expect(model.attachments == [h.photo])
        model.commandMenu = nil
        model.draftText = "/help"
        await model.sendCurrentDraft()
        #expect(model.commandMenu == nil && model.commandNotice?.reason == .commandInteractive)
        #expect(model.draftText == "/help")
        model.draftText = "/he"
        model.selectCommand(try #require(model.matchingCommands.first))
        #expect(model.commandNotice?.reason == .commandInteractive && model.draftText == "/help")
        model.selectCommand(compact)
        #expect(model.draftText == "/compact " && model.commandNotice == nil)
        #expect(model.sendingMessages.isEmpty && model.queuedInputs.isEmpty)
        #expect(await h.server.calls["session/prompt"] == nil)
        #expect(await h.server.calls["session/command"] == nil)
    }
}
