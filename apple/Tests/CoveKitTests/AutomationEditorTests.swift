import AgentBridgeKit
import Foundation
import Testing

@testable import CoveKit

@Suite("Automation dialog", .timeLimit(.minutes(1)))
@MainActor
struct AutomationEditorTests {
    private struct Setup {
        let menu: MenuHarness
        let id: ScopedTaskID
        var coordinator: AppCoordinator { menu.coordinator }
        var domain: DomainModel { menu.domain }

        @MainActor func task() throws -> CoveTask { try #require(coordinator.automation(id)) }

        func sent<Params: Decodable>(_ op: String, as type: Params.Type) async throws -> Params {
            let calls = await menu.server.calls[op] ?? []
            #expect(calls.count == 1)
            return try #require(calls.first).decode(as: type)
        }
    }

    private static func connected(
        accepts: Bool = true, _ change: (inout CoveTask) -> Void = { _ in }
    ) async throws -> Setup {
        let menu = try await MenuHarness.connected()
        var task = try #require(menu.server.fixture.tasks.first)
        change(&task)
        menu.domain.replaceTasks([task], cursor: nil)
        for op in accepts ? [CoveOps.taskCreate.name, CoveOps.taskUpdate.name] : [] {
            try await menu.server.reply(op, with: TaskCreateResult(task: task))
        }
        return Setup(menu: menu, id: ScopedTaskID(domainID: menu.domain.id, taskID: task.id))
    }

    @Test func aNewOneSendsWhatTheBoxShows() async throws {
        let setup = try await Self.connected()
        let model = AutomationEditorModel(coordinator: setup.coordinator, domainID: setup.domain.id)
        #expect(!model.canSave && !model.hasChanges)

        model.rule = .weekly(.init(days: [1], time: "09:00"))
        model.box.draftText = "Run the tests; fix what fails"
        model.box.attachments = [setup.menu.photo]
        model.box.chooseDevice(NewSessionModelTests.mini)
        model.box.choose(
            .checkout(projectID: NewSessionModelTests.harbor, worktreeID: NewSessionModelTests.retry))
        await model.box.loadModelMenu()
        #expect(model.canSave && model.hasChanges && model.canHaveWorktree)
        model.ownWorktree = true
        model.whileRunning = .atOnce(3)
        model.closesSession = true
        #expect(await model.save())

        let sent = try await setup.sent(CoveOps.taskCreate.name, as: TaskCreateParams.self)
        #expect(sent.name == "Run the tests" && sent.maxRunning == 3 && sent.whenFull == .queue)
        #expect(sent.closeSession == true)
        #expect(sent.triggers == [.schedule(.init(rule: model.rule, timezone: TimeZone.current.identifier))])
        guard case .create(let action) = sent.action else {
            Issue.record("opens a session of its own")
            return
        }
        #expect(action.workspace == NewSessionModelTests.harbor && action.device == NewSessionModelTests.mini)
        // A worktree of its own comes from the project, not from the checkout that was picked.
        #expect(action.newWorktree && action.worktree == nil)
        #expect(action.prompt == "Run the tests; fix what fails" && action.attachments.map(\.ref) == ["photo-ref"])
        #expect(action.config["model"] == model.box.selectedModel?.model)
    }

    @Test func changingTheNameKeepsEverythingElseAsItWasSaved() async throws {
        let setup = try await Self.connected { task in
            guard case .create(var action) = task.action else { return }
            action.service = "provider-elsewhere"
            action.config = ["model": "a-model-no-menu-has", "effort": "high", "mode": "plan"]
            action.attachments = [.init(ref: "f1", as: .attachment, name: "notes.md")]
            task.action = .create(action)
            task.maxRunning = 4
        }
        let original = try setup.task()
        let model = AutomationEditorModel(
            coordinator: setup.coordinator, domainID: setup.domain.id, original: original)
        await model.box.loadModelMenu()
        #expect(model.box.attachments.map(\.name) == ["notes.md"])
        #expect(!model.hasChanges)
        model.name = "Every night"
        #expect(model.hasChanges)
        #expect(await model.save())

        let sent = try await setup.sent(CoveOps.taskUpdate.name, as: TaskUpdateParams.self)
        #expect(sent.version == original.version && sent.changes.name == "Every night" && sent.changes.maxRunning == 4)
        guard case .create(var action) = sent.changes.action, case .create(let was) = original.action else {
            Issue.record("opens a session of its own")
            return
        }
        #expect(action.attachments.map(\.ref) == ["f1"])
        // The file's name is the hub's to fill in.
        action.attachments = was.attachments
        #expect(action == was)
    }

    /// Made with `cove task`, which can leave the model to the agent and skip next to several at once.
    @Test func whatThePickersHaveNoWordForIsSavedAsItWas() async throws {
        let setup = try await Self.connected { task in
            guard case .create(var action) = task.action else { return }
            action.service = nil
            action.config = [:]
            task.action = .create(action)
            task.maxRunning = 2
            task.whenFull = .skip
        }
        let original = try setup.task()
        let model = AutomationEditorModel(
            coordinator: setup.coordinator, domainID: setup.domain.id, original: original)
        await model.box.loadModelMenu()
        #expect(!model.hasChanges && model.whileRunning == .atOnce(2))
        model.name = "Every night"
        #expect(await model.save())
        let sent = try await setup.sent(CoveOps.taskUpdate.name, as: TaskUpdateParams.self)
        #expect(sent.changes.maxRunning == 2 && sent.changes.whenFull == .skip)
        guard case .create(let action) = sent.changes.action else {
            Issue.record("opens a session of its own")
            return
        }
        #expect(action.config.isEmpty && action.service == nil)
    }

    @Test func aTimeThatComesWhileOneRunsIsLeftOutWhenItSaysSo() async throws {
        let setup = try await Self.connected { $0.whenFull = .skip }
        let original = try setup.task()
        let model = AutomationEditorModel(
            coordinator: setup.coordinator, domainID: setup.domain.id, original: original)
        await model.box.loadModelMenu()
        #expect(model.whileRunning == .skip)
        #expect(await model.save())
        let sent = try await setup.sent(CoveOps.taskUpdate.name, as: TaskUpdateParams.self)
        #expect(sent.changes.maxRunning == 1 && sent.changes.whenFull == .skip)
        model.whileRunning = .queue
        #expect(model.hasChanges)
    }

    /// Renaming one never changes what it runs with, whatever the device has lost since.
    @Test func whatTheDeviceNoLongerHasStaysUntilAnotherIsPicked() async throws {
        let gone = ModelSelection(service: nil, model: "retired", effort: "high")
        for agent in ["claude-code", "uninstalled"] {
            let setup = try await Self.connected { task in
                guard case .create(var action) = task.action else { return }
                action.agent = agent
                action.config = ["model": gone.model, "effort": "high"]
                task.action = .create(action)
            }
            let menu = MenuModel(name: "newest", efforts: ["low"], defaultEffort: "low", imageInput: true)
            for provider in [nil] + setup.menu.server.fixture.providers.map(Optional.some) {
                try await setup.menu.server.reply(
                    CoveOps.modelMenu.name, for: provider?.id,
                    with: ModelMenuResult(items: [menu], provider: provider?.id, name: provider?.name))
            }
            let original = try setup.task()
            let model = AutomationEditorModel(
                coordinator: setup.coordinator, domainID: setup.domain.id, original: original)
            await model.box.loadModelMenu()
            #expect(model.box.agent?.id == agent)
            #expect((model.box.unavailableReason != nil) == (agent == "uninstalled"))
            if agent == "claude-code" {
                #expect(!model.box.modelMenu.groups(fallback: model.box.config).isEmpty)
                #expect(model.box.selectedModel == gone)
            }
            model.name = "Every night"
            #expect(await model.save())
            let sent = try await setup.sent(CoveOps.taskUpdate.name, as: TaskUpdateParams.self)
            guard case .create(let action) = sent.changes.action else {
                Issue.record("opens a session of its own")
                return
            }
            #expect(action.agent == agent && action.config["model"] == "retired" && action.config["effort"] == "high")
        }
    }

    @Test func aFileThatDidNotGoUpIsNotLeftOutInSilence() async throws {
        let setup = try await Self.connected()
        let model = AutomationEditorModel(
            coordinator: setup.coordinator, domainID: setup.domain.id, original: try setup.task())
        await model.box.loadModelMenu()
        #expect(model.canSave)
        for state in [DraftAttachmentItem.UploadState.failed(message: ""), .tooLarge(maxBytes: 1)] {
            var file = setup.menu.photo
            file.state = state
            model.box.attachments = [file]
            #expect(!model.canSave)
        }
        model.box.removeAttachment(id: setup.menu.photo.id)
        #expect(model.canSave)
    }

    @Test func aSavedImageCanGoAsAFileAndBack() async throws {
        let setup = try await Self.connected { task in
            guard case .create(var action) = task.action else { return }
            action.attachments = [.init(ref: "f1", as: .image, name: "a.png")]
            task.action = .create(action)
        }
        let model = AutomationEditorModel(
            coordinator: setup.coordinator, domainID: setup.domain.id, original: try setup.task())
        #expect(model.box.taskFiles.map(\.isImage) == [true])
        model.box.toggleSendAsFile(id: "f1")
        #expect(model.box.taskFiles.map(\.isImage) == [false])
        model.box.toggleSendAsFile(id: "f1")
        #expect(model.box.taskFiles.map(\.isImage) == [true] && model.box.failure == nil)
    }

    @Test func timesOfARuleThatCannotBeAskedAboutAreNotTheOnesBefore() async throws {
        let setup = try await Self.connected()
        let model = AutomationEditorModel(coordinator: setup.coordinator, domainID: setup.domain.id)
        let next = ["2030-01-07T09:00:00Z", "2030-01-08T09:00:00Z"].map(Timestamp.init(rawValue:))
        try await setup.menu.server.reply(CoveOps.taskPreview.name, with: TaskPreviewResult(next: next))
        await model.loadTimes()
        #expect(model.times.count == 2 && !model.neverRuns)
        try await setup.menu.server.reply(CoveOps.taskPreview.name, with: TaskPreviewResult(next: []))
        model.rule = .once(at: "2020-01-01T09:00")
        await model.loadTimes()
        #expect(model.times.isEmpty && model.neverRuns)
        await setup.menu.server.reject(CoveOps.taskPreview.name, name: "internal")
        model.rule = .daily(time: "10:00")
        await model.loadTimes()
        #expect(model.times.isEmpty && !model.neverRuns)
    }

    @Test func goingOnInTheSameSessionRunsOneAtATime() async throws {
        let setup = try await Self.connected()
        let model = AutomationEditorModel(
            coordinator: setup.coordinator, domainID: setup.domain.id, original: try setup.task())
        await model.box.loadModelMenu()
        #expect(model.sessions == .each && model.writtenSession == nil)
        model.whileRunning = .atOnce(5)
        model.closesSession = true
        model.sessions = .same
        #expect(!model.canRunSeveral && model.whileRunning == .queue && model.canCloseSession && model.canSave)
        #expect(await model.save())
        let sent = try await setup.sent(CoveOps.taskUpdate.name, as: TaskUpdateParams.self)
        #expect(sent.changes.sameSession == true && sent.changes.maxRunning == 1 && sent.changes.closeSession == true)
    }

    /// Made with `cove task`: it stays what it is until another choice is made.
    @Test func oneThatWritesToASessionKeepsItsSession() async throws {
        let menu = try await MenuHarness.connected()
        let open = try #require(menu.domain.sessions.values.first { $0.archivedAt == nil }).summary.id
        let closed = try #require(menu.domain.sessions.values.first { $0.archivedAt != nil }).summary.id
        for (session, name) in [(open, menu.domain.sessionName(open)), (closed, nil)] {
            let setup = try await Self.connected { task in
                task.action = .send(.init(session: session, prompt: "Anything new?", attachments: []))
            }
            let model = AutomationEditorModel(
                coordinator: setup.coordinator, domainID: setup.domain.id, original: try setup.task())
            #expect(model.sessions == .written(session) && model.writtenSession == session && model.writes)
            #expect(model.openSessionName(session) == name && model.canSave)
            #expect(!model.canCloseSession && !model.canRunSeveral)
            // An archived conversation will be restored on dispatch.
            #expect(await model.save())
            let sent = try await setup.sent(CoveOps.taskUpdate.name, as: TaskUpdateParams.self)
            #expect(sent.explicitChange == true)
            #expect(sent.changes.action == .send(.init(session: session, prompt: "Anything new?", attachments: [])))
            #expect(sent.changes.sameSession == false && sent.changes.closeSession == false)
        }
    }

    @Test func aTopicAndItsLeadAreKeptTogether() async throws {
        let setup = try await Self.connected { task in
            task.action = .send(.init(session: "lead", topic: "topic", prompt: "Ask", attachments: []))
        }
        let model = AutomationEditorModel(
            coordinator: setup.coordinator, domainID: setup.domain.id, original: try setup.task())
        #expect(model.destination.mode == .topic && !model.hasChanges)
        model.destination.mode = .newSession
        #expect(model.sessions == .each && model.hasChanges)
        model.destination.mode = .topic
        #expect(await model.save())
        let sent = try await setup.sent(CoveOps.taskUpdate.name, as: TaskUpdateParams.self)
        #expect(sent.changes.action == .send(.init(session: "lead", topic: "topic", prompt: "Ask", attachments: [])))
        let filter = PluginEventSelection(plugin: "mail", types: ["received"], sources: [.init(id: "i", name: "Inbox")])
        #expect(PluginEventSelection(filter.trigger) == filter)
    }

    @Test func aTerminalCommandStaysOne() async throws {
        let setup = try await Self.connected { task in
            guard case .create(var action) = task.action else { return }
            action.agent = AutomationText.terminalAgent
            action.config = [:]
            action.prompt = "bun test"
            action.attachments = [.init(ref: "f1", as: .attachment, name: "notes.md")]
            task.action = .create(action)
        }
        let model = AutomationEditorModel(
            coordinator: setup.coordinator, domainID: setup.domain.id,
            original: try setup.task())
        #expect(model.isCommand && model.canSave && model.box.unavailableReason == nil)
        model.event = .init(plugin: "mail", types: ["received"])
        #expect(!model.canSave)
        model.event = nil
        model.box.draftText = "bun test --bail"
        model.box.removeAttachment(id: "f1")
        #expect(await model.save())
        let sent = try await setup.sent(CoveOps.taskUpdate.name, as: TaskUpdateParams.self)
        guard case .create(let action) = sent.changes.action else {
            Issue.record("runs a command")
            return
        }
        #expect(
            action.agent == AutomationText.terminalAgent && action.prompt == "bun test --bail" && action.config.isEmpty)
        #expect(action.attachments.isEmpty)
    }

    @Test func aRefusalSaysWhyAndKeepsTheDialog() async throws {
        let setup = try await Self.connected(accepts: false)
        let model = AutomationEditorModel(
            coordinator: setup.coordinator, domainID: setup.domain.id,
            original: try setup.task())
        await model.box.loadModelMenu()
        await setup.menu.server.reject(CoveOps.taskUpdate.name, name: "conflict")
        #expect(await model.save() == false)
        #expect(model.failure?.sentence == "Couldn’t save: it was changed elsewhere")
        await setup.menu.server.reject(CoveOps.taskUpdate.name, name: "invalid_rule")
        #expect(await model.save() == false)
        #expect(model.failure?.sentence == "Couldn’t save: this time won’t come")
        model.rule = .daily(time: "10:00")
        #expect(model.failure == nil)
    }

    @Test func aRefusedActionIsSaidOnItsRowUntilTheNextTry() async throws {
        let setup = try await Self.connected()
        await setup.menu.server.reject(CoveOps.taskResume.name, name: "once_done")
        await setup.coordinator.setAutomation(setup.id, paused: false)
        #expect(
            setup.coordinator.automationFailure(setup.id)?.sentence
                == "Couldn’t complete the action: its time has passed")
        let task = try setup.task()
        try await setup.menu.server.reply(CoveOps.taskPause.name, with: TaskCreateResult(task: task))
        await setup.coordinator.setAutomation(setup.id, paused: true)
        #expect(setup.coordinator.automationFailure(setup.id) == nil)
    }
}
