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
        let example = AutomationEditorModel.Example(
            name: "", rule: .weekly(.init(days: [1], time: "09:00")), prompt: "")
        let model = AutomationEditorModel(
            coordinator: setup.coordinator, domainID: setup.domain.id, example: example)
        #expect(!model.canSave && !model.hasChanges)

        model.box.draftText = "Run the tests; fix what fails"
        model.box.attachments = [setup.menu.photo]
        model.box.chooseDevice(NewSessionModelTests.mini)
        model.box.choose(
            .checkout(projectID: NewSessionModelTests.harbor, worktreeID: NewSessionModelTests.retry))
        await model.box.loadModelMenu()
        #expect(model.canSave && model.hasChanges && model.canHaveWorktree)
        model.ownWorktree = true
        model.parallel = 3
        #expect(await model.save())

        let sent = try await setup.sent(CoveOps.taskCreate.name, as: TaskCreateParams.self)
        #expect(sent.name == "Run the tests" && sent.maxRunning == 3)
        #expect(sent.triggers == [.schedule(.init(rule: example.rule, timezone: TimeZone.current.identifier))])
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

    @Test func writingToASessionQueuesAndKeepsTheText() async throws {
        let setup = try await Self.connected()
        let model = AutomationEditorModel(coordinator: setup.coordinator, domainID: setup.domain.id)
        model.box.draftText = "Anything new?"
        model.parallel = 5
        #expect(setup.domain.sessions.values.contains { $0.archivedAt != nil })
        #expect(model.sessions.allSatisfy { $0.archivedAt == nil })
        let session = try #require(model.sessions.first)
        model.sessionID = session.summary.id
        #expect(model.name(of: session).isEmpty == false && model.canSave)
        #expect(await model.save())
        let sent = try await setup.sent(CoveOps.taskCreate.name, as: TaskCreateParams.self)
        #expect(sent.action == .send(.init(session: session.summary.id, prompt: "Anything new?", attachments: [])))
        #expect(sent.maxRunning == 1)

        model.sessionID = setup.domain.sessions.values.first { $0.archivedAt != nil }?.summary.id
        #expect(model.sessionID != nil && model.session == nil && !model.canSave)
    }

    @Test func aTerminalCommandStaysOne() async throws {
        let setup = try await Self.connected { task in
            guard case .create(var action) = task.action else { return }
            action.agent = AutomationText.terminalAgent
            action.config = [:]
            action.prompt = "bun test"
            task.action = .create(action)
        }
        let model = AutomationEditorModel(
            coordinator: setup.coordinator, domainID: setup.domain.id,
            original: try setup.task())
        #expect(model.isCommand && model.canSave)
        model.box.draftText = "bun test --bail"
        #expect(await model.save())
        let sent = try await setup.sent(CoveOps.taskUpdate.name, as: TaskUpdateParams.self)
        guard case .create(let action) = sent.changes.action else {
            Issue.record("runs a command")
            return
        }
        #expect(
            action.agent == AutomationText.terminalAgent && action.prompt == "bun test --bail" && action.config.isEmpty)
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
