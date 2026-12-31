import AgentBridgeKit
import Foundation
import Testing

@testable import CoveKit

@Suite("New session page", .timeLimit(.minutes(1)))
@MainActor
struct NewSessionModelTests {
    static let mini = "0190a8f0-0000-7000-8000-000000000020"
    static let macBook = "0190a8f0-0000-7000-8000-000000000021"
    static let harbor = "0190a8f0-0000-7000-8000-000000000100"
    static let retry = "0190a8f0-0000-7000-8000-000000000102"
    static let lantern = "0190a8f0-0000-7000-8000-000000000110"
    static let lanternMain = "0190a8f0-0000-7000-8000-000000000111"

    private func acceptCreation(_ h: MenuHarness) async throws {
        var session = try #require(h.server.fixture.abpSnapshots[h.row.summary.id]?.session)
        session.id = "sess-new-1"
        try await h.server.reply(CoveOps.sessionCreate.name, with: SessionCreateResult(session: session))
    }

    private func creations(_ h: MenuHarness) async throws -> [SessionCreateParams] {
        let calls = await h.server.calls[CoveOps.sessionCreate.name] ?? []
        return try calls.map { try $0.decode(as: SessionCreateParams.self) }
    }

    @Test func aWrittenDraftKeepsItsTargetWhileABranchChangesOnlyTheTarget() async throws {
        let h = try await MenuHarness.connected()
        let model = h.coordinator.newSession

        model.open(
            from: .branch(domainID: h.domain.id, deviceID: Self.mini, workspaceID: Self.harbor, worktreeID: Self.retry))
        #expect(model.target?.place == .checkout(projectID: Self.harbor, worktreeID: Self.retry))
        #expect(model.placeName?.name == "fix-retry-backoff")

        model.draftText = "add jitter"
        model.chooseAgent("codex")
        model.open(from: .home)
        #expect(model.target?.place == .checkout(projectID: Self.harbor, worktreeID: Self.retry))
        #expect(model.agent?.id == "codex")

        model.open(
            from: .branch(domainID: h.domain.id, deviceID: Self.macBook, workspaceID: Self.lantern, worktreeID: nil))
        #expect(model.target?.place == .checkout(projectID: Self.lantern, worktreeID: Self.lanternMain))
        #expect(model.draftText == "add jitter")
        #expect(model.agent?.id == "codex")

        model.draftText = ""
        model.open(from: .home)
        #expect(model.agent?.id == "claude-code")
    }

    @Test func anotherDeviceStartsFromItsOwnDefaultsAndKeepsTheDraft() async throws {
        let h = try await MenuHarness.connected()
        let model = h.coordinator.newSession
        model.open(
            from: .branch(domainID: h.domain.id, deviceID: Self.mini, workspaceID: Self.harbor, worktreeID: Self.retry))
        model.draftText = "ship it"
        model.attachments = [h.photo]
        model.chooseAgent("codex")
        await model.modelMenu.load(model.modelTarget, client: nil)
        let first = try #require(model.modelMenu.groups(fallback: model.config).first?.items.first)
        model.modelMenu.select(ModelSelection(service: nil, model: first.name, effort: "low"))
        #expect(model.selectedModel?.effort == "low")

        model.chooseDevice(Self.macBook)
        #expect(model.target?.place == .checkout(projectID: Self.lantern, worktreeID: Self.lanternMain))
        #expect(model.agent?.id == "claude-code")
        #expect(model.selectedModel == nil && model.modelMenu.selection == nil)
        #expect(model.draftText == "ship it")
        #expect(model.attachments == [h.photo])
        #expect(model.label?.device == "MacBook Pro")
    }

    @Test func sendingMakesOneSessionWithItsNewWorktreeAndRemembersTheAgent() async throws {
        let h = try await MenuHarness.connected()
        try await acceptCreation(h)
        let model = h.coordinator.newSession
        model.open(from: .branch(domainID: h.domain.id, deviceID: Self.mini, workspaceID: Self.harbor, worktreeID: nil))
        let project = try #require(model.world?.project(Self.harbor))
        var form = try #require(model.newWorktreeForm(for: project, branches: []))
        #expect(form.base == "main")
        #expect(WorktreeNameRules.isValid(form.name))
        let another = model.nextWorktreeName(for: project, branches: [], excluding: form.name)
        #expect(WorktreeNameRules.isValid(another) && another != form.name)
        form.setName("quiet-otter")
        let fresh = try #require(form.validation(in: project, branches: []).fresh)
        model.choose(.fresh(projectID: Self.harbor, fresh))
        model.chooseAgent("codex")
        model.draftText = "add jitter, tests first"

        let modelMode = try #require(model.config.mode?.value)
        let first = MenuModel(name: "raw-first", efforts: ["low", "high"], defaultEffort: "high", imageInput: true)
        try await h.server.reply(
            CoveOps.modelMenu.name, with: ModelMenuResult(items: [first], provider: nil, name: nil))
        await model.loadModelMenu()
        #expect(model.selectedModel == ModelSelection(service: nil, model: first.name, effort: "high"))
        model.attachments = [
            h.photo,
            DraftAttachmentItem(
                id: "notes", name: "notes.txt", mime: "text/plain", sizeBytes: 1, isImage: false,
                data: Data([1]), state: .uploaded(ref: "notes-ref", partKind: .attachment)),
        ]
        let created = await model.create { id in model.showFirstInput(in: id) }
        #expect(created == ScopedSessionID(domainID: h.domain.id, sessionID: "sess-new-1"))
        let sent = try await creations(h)
        #expect(sent.count == 1)
        #expect(sent.first?.agent == "codex")
        let id = try #require(created)
        let detail = try #require(h.coordinator.detailModel(for: id))
        let bubble = try #require(detail.sendingMessages.first)
        #expect(bubble.id == sent.first?.firstInput?.inputID)
        #expect(bubble.text == "add jitter, tests first")
        #expect(bubble.attachments.map(\.ref) == ["photo-ref", "notes-ref"])
        #expect(TimelineAttachment.files(bubble.attachments).map(\.ref) == ["notes-ref"])
        #expect(detail.header.agentID == "codex" && detail.header.isStarting)
        await detail.refreshFromClient()
        #expect(detail.sendingMessages == [bubble])
        #expect(detail.header.isStarting)
        #expect(
            sent.first?.place
                == .newWorktree(
                    NewWorktree(
                        workspace: Self.harbor, name: "quiet-otter",
                        branch: .newBranch(NewBranch(new: "quiet-otter", base: "main")))))
        #expect(sent.first?.config?["model"] == first.name && sent.first?.config?["effort"] == "high")
        #expect(sent.first?.config?["mode"] == modelMode)
        #expect(sent.first?.service == nil)
        #expect(h.coordinator.preferences.lastAgent == "codex")
        #expect(model.draftText.isEmpty)
    }

    @Test func restoringAPersistedDraftAlsoResolvesAnInitialTarget() async throws {
        let h = try await MenuHarness.connected()
        await h.coordinator.persistDraft("keep me", key: LocalPreferences.newSessionDraftKey)
        let model = h.coordinator.newSession
        model.open(from: .home)
        #expect(model.draftText == "keep me")
        #expect(model.target?.domainID == h.domain.id)
        #expect(model.agent != nil)
    }

    @Test func aProviderPickSurvivesReturningToTheDraftAndGoesToTheSelectedWorktreeOnce() async throws {
        let h = try await MenuHarness.connected()
        try await acceptCreation(h)
        let model = h.coordinator.newSession
        model.open(
            from: .branch(domainID: h.domain.id, deviceID: Self.mini, workspaceID: Self.harbor, worktreeID: Self.retry))
        let choice = h.choice
        let item = MenuModel(name: choice.model, efforts: ["low", "high"], defaultEffort: "low", imageInput: false)
        try await h.server.reply(CoveOps.modelMenu.name, with: ModelMenuResult(items: [], provider: nil, name: nil))
        try await h.server.reply(
            CoveOps.modelMenu.name, for: h.provider.id,
            with: ModelMenuResult(items: [item], provider: h.provider.id, name: h.provider.name))
        await model.loadModelMenu()
        model.modelMenu.select(choice)
        model.pick(option: "mode", value: "plan")
        model.draftText = "go"
        model.open(from: .home)
        #expect(model.selectedModel == choice)
        #expect(await model.create() != nil)
        let calls = try await creations(h)
        #expect(calls.count == 1)
        let sent = try #require(calls.first)
        #expect(sent.device == Self.mini && sent.place == .worktree(Self.retry))
        #expect(sent.service == choice.service)
        #expect(sent.config?["model"] == "team/demo" && sent.config?["effort"] == "high")
        #expect(sent.config?["mode"] == "plan")
        #expect(model.modelMenu.selection == nil)
    }

    @Test func importedFoldersAreTheOnesTheHubNames() async throws {
        let h = try await MenuHarness.connected()
        let model = h.coordinator.newSession
        model.open(from: .branch(domainID: h.domain.id, deviceID: Self.mini, workspaceID: Self.harbor, worktreeID: nil))

        try await h.server.reply(
            CoveOps.fsBrowse.name,
            with: FsBrowseResult(
                items: [
                    .init(name: "harbor", isRepo: true),
                    .init(name: "kiln", isRepo: true, workspace: "ws-kiln"),
                    .init(name: "notes", isRepo: false),
                ],
                path: "/home/dev/code", workspace: "ws-code"))
        let page = try await model.folders(deviceID: Self.mini, path: "/home/dev/code")
        #expect(page.imported)
        #expect(page.title == "code")
        #expect(page.folders.map(\.path) == ["/home/dev/code/harbor", "/home/dev/code/kiln", "/home/dev/code/notes"])
        #expect(page.folders.map(\.imported) == [false, true, false])
        #expect(page.folders.map(\.isGitRepo) == [true, true, false])
    }

    @Test func aWorktreeMadeForASessionThatDidNotStartBecomesTheTarget() async throws {
        let h = try await MenuHarness.connected()
        let kept = Worktree(
            id: "wt-kept", name: "quiet-otter", path: "/home/dev/.cove/worktrees/harbor/quiet-otter",
            branch: "quiet-otter", main: false, liveSessions: 0)
        try await h.server.reject(
            CoveOps.sessionCreate.name,
            with: CoveErrorData(
                name: CoveErrorName.worktreeCreatedSessionFailed.rawValue, message: "launch failed", worktree: kept))
        try await acceptCreation(h)
        var workspaces = h.server.fixture.workspaces
        let index = try #require(workspaces.firstIndex { $0.id == Self.harbor })
        workspaces[index].worktrees.append(kept)
        let before = await h.server.calls[CoveOps.worktreeList.name]?.count ?? 0
        try await h.server.reply(
            CoveOps.worktreeList.name,
            with: WorktreeListResult(
                items: workspaces, cursor: Cursor(epoch: 1, seq: 10)))
        let model = h.coordinator.newSession
        model.open(from: .branch(domainID: h.domain.id, deviceID: Self.mini, workspaceID: Self.harbor, worktreeID: nil))
        model.choose(
            .fresh(projectID: Self.harbor, FreshWorktree(name: "quiet-otter", branch: .new("quiet-otter", base: nil))))
        model.draftText = "try again"

        #expect(await model.create() == nil)
        #expect(model.failure?.action == .keptWorktree)
        #expect(model.target?.place == .checkout(projectID: Self.harbor, worktreeID: "wt-kept"))
        #expect(model.draftText == "try again")
        #expect(model.label?.last == .branch(kept.name))
        #expect(model.placeName?.path == kept.path)
        #expect(await model.create() != nil)
        #expect(try await creations(h).last?.place == .worktree(kept.id))
        await h.coordinator.runtimes[h.domain.id]?.waitForPendingRefetches()
        #expect(await h.server.calls[CoveOps.worktreeList.name]?.count == before + 1)
        #expect(h.domain.workspaces[Self.harbor]?.worktrees.filter { $0.id == kept.id }.count == 1)
    }

    @Test func aConfirmedRequestPreservesEditsMadeWhileChecking() async throws {
        let h = try await MenuHarness.connected()
        let model = h.coordinator.newSession
        model.open(from: .home)
        model.draftText = "first"
        await h.server.setUnknownOnCreate(
            true,
            sequence: [
                RequestGetResult(
                    state: .done, op: CoveOps.sessionCreate.name,
                    result: .object(["session": .object(["id": .string("started")])]))
            ])
        #expect(await model.create() == nil)
        model.draftText = "follow up"
        await model.persistDraft()
        #expect(await model.checkUnknownRequest()?.sessionID == "started")
        #expect(model.draftText == "follow up")
        #expect(h.coordinator.preferences.drafts[LocalPreferences.newSessionDraftKey] == "follow up")
        #expect(model.canSend)
    }

    private func addOtherDomain(to h: MenuHarness) {
        let record = DomainRecord(
            id: "other", name: "Other", addresses: [], fingerprint: h.domain.record.fingerprint)
        let other = DomainModel(record: record, now: { Date(timeIntervalSince1970: 42) })
        other.replaceDevices(h.server.fixture.devices, cursor: nil)
        other.replaceWorkspaces(h.server.fixture.workspaces, cursor: nil)
        other.replaceSessions(h.server.fixture.sessions, cursor: nil)
        h.coordinator.appStore.upsert(other)
    }

    @Test(arguments: [true, false])
    func changingDomainsKeepsOnlyTheText(fromSession: Bool) async throws {
        let http = MockUploadHTTPTransport()
        let h = try await MenuHarness.connected(httpTransport: http)
        let model = h.coordinator.newSession
        model.open(from: .home)
        addOtherDomain(to: h)
        model.draftText = "keep me"
        model.attachments = [h.photo]
        model.open(from: .session(ScopedSessionID(domainID: h.domain.id, sessionID: h.row.summary.id)))
        #expect(model.attachments == [h.photo])

        let entry: NewSessionEntry =
            fromSession
            ? .session(ScopedSessionID(domainID: "other", sessionID: h.row.summary.id))
            : .branch(domainID: "other", deviceID: Self.mini, workspaceID: Self.harbor, worktreeID: Self.retry)
        model.open(from: entry)
        #expect(model.target?.domainID == "other")
        #expect(model.draftText == "keep me")
        #expect(model.attachments.isEmpty && model.failure == nil)
        #expect(await http.recorded.isEmpty)
    }

    @Test(arguments: [true, false])
    func reopeningADraftAfterLeavingItsDomain(anotherDomain: Bool) async throws {
        let h = try await MenuHarness.connected()
        if anotherDomain { addOtherDomain(to: h) }
        let model = h.coordinator.newSession
        model.open(from: .session(ScopedSessionID(domainID: h.domain.id, sessionID: h.row.summary.id)))
        model.choose(
            .fresh(projectID: Self.harbor, FreshWorktree(name: "quiet-otter", branch: .new("quiet-otter", base: nil))))
        model.draftText = "finish this"
        model.attachments = [h.photo]

        await h.coordinator.leaveDomain(domainID: h.domain.id)
        model.open(from: .home)
        #expect(model.draftText == "finish this")
        #expect(model.attachments.isEmpty)
        #expect(model.target?.domainID == (anotherDomain ? "other" : nil))
        #expect(model.placeName?.name != "quiet-otter")
    }

    @Test(arguments: [true, false])
    func editingTheLaunchClearsAnEarlierFailure(changeAgent: Bool) async throws {
        let h = try await MenuHarness.connected()
        let model = h.coordinator.newSession
        model.open(from: .branch(domainID: h.domain.id, deviceID: Self.mini, workspaceID: Self.harbor, worktreeID: nil))
        model.chooseAgent("codex")
        model.draftText = "try again"
        await h.server.reject(CoveOps.sessionCreate.name, name: CoveErrorName.launchFailed.rawValue)
        #expect(await model.create() == nil)
        #expect(model.failure?.action == .startAgent)
        if changeAgent {
            model.chooseAgent("claude-code")
        } else {
            model.pick(option: "mode", value: "plan")
        }
        #expect(model.failure == nil)
        #expect(model.draftText == "try again")
    }
}
