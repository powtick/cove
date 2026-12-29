import AgentBridgeKit
import CoveKit
import Foundation
import Testing

@Suite("Simulator regressions")
struct LiveRegressionModelTests {
    @MainActor
    @Test func joinsDevicesToHostUpdatesByTheRegisteredHostID() throws {
        let fixture = try MockHubFixture.loadDefault()
        let domain = DomainModel(record: try fixture.makeDomainRecord())
        var device = try #require(fixture.devices.first { $0.node != nil })
        device.node?.hostID = "transport-host"
        domain.replaceDevices([device], cursor: nil)
        var host = try #require(fixture.hosts.first)
        host.host = Host(id: "transport-host", name: device.name)
        var unrelated = host
        unrelated.host = Host(id: device.id, name: device.id)
        domain.replaceHosts([unrelated, host])
        #expect(domain.host(forDeviceID: device.id)?.host.id == "transport-host")

        host.status = .unreachable
        domain.apply(.hostChanged(host))
        #expect(domain.host(forDeviceID: device.id)?.status == .unreachable)
    }

    @MainActor
    @Test func groupsTheABPWorktreeUnderItsRepositoryInsteadOfTheRawHostId() throws {
        let fixture = try MockHubFixture.loadDefault()
        let domain = DomainModel(record: try fixture.makeDomainRecord())
        let repo = try #require(fixture.workspaces.first { !$0.worktrees.isEmpty })
        let worktree = try #require(repo.worktrees.first)
        var session = try #require(fixture.sessions.first)
        session.device = repo.device
        session.worktree = .init(id: worktree.id, path: worktree.path, branch: worktree.branch)
        session.summary.workspace = Workspace(id: worktree.id, name: worktree.id)

        domain.replaceWorkspaces([repo], cursor: nil)
        domain.replaceSessions([session], cursor: nil)

        let row = try #require(domain.sessionListEntries.first)
        #expect(row.workspaceID == repo.id)
        #expect(row.worktreeID == worktree.id)
        #expect(row.repoName == (repo.repo?.name ?? repo.name))
    }

    /// A device whose app is open but whose node is down: its sessions are out of reach, read as "Device
    /// offline"; with the hub out of reach they are only unknown.
    @MainActor
    @Test func sessionsFollowTheNodeNotTheDevicesClients() throws {
        let fixture = try MockHubFixture.loadDefault()
        let domain = DomainModel(record: try fixture.makeDomainRecord())
        var device = try #require(fixture.devices.first { $0.node != nil })
        device.online = true
        device.node?.online = false
        var session = try #require(fixture.sessions.first)
        session.device = device.id
        session.archivedAt = nil
        domain.apply(.stateChanged(.connected))
        domain.replaceDevices([device], cursor: nil)
        domain.replaceSessions([session], cursor: nil)

        let offline = try #require(domain.sessionListEntries.first)
        #expect(offline.dotState == .offline)
        #expect(offline.deviceOffline)

        device.node?.online = true
        domain.replaceDevices([device], cursor: nil)
        #expect(domain.sessionListEntries.first?.dotState != .offline)

        domain.apply(.stateChanged(.disconnected))
        let unknown = try #require(domain.sessionListEntries.first)
        #expect(unknown.dotState == .offline)
        #expect(!unknown.deviceOffline)
    }

    @Test func startupScreenKeepsTheConversationAndYieldsToAnIdentifiedInteraction() throws {
        var snapshot = try firstSnapshot(MockHubFixture.loadDefault())
        let cards = snapshot.interactions
        snapshot.interactions = []
        snapshot.session.state.startupBlocked = true
        let blocked = project(snapshot)
        #expect(blocked.header.startupBlocked)
        #expect(blocked.header.dotState == .waiting)
        #expect(!blocked.header.canComposePrompt)
        #expect(!blocked.header.isWorking)
        #expect(blocked.pendingCard == nil)
        snapshot.interactions = cards
        if cards.contains(where: { $0.state.isOpen }) {
            #expect(!project(snapshot).header.startupBlocked)
        }
        snapshot.session.state.startupBlocked = nil
        #expect(!project(snapshot).header.startupBlocked)
    }

    @Test func unconfirmedInputsOnlyOfferRetryForTheirOwnPause() throws {
        var snapshot = try firstSnapshot(MockHubFixture.loadDefault())
        let at = snapshot.session.createdAt
        var pending = PendingInput(
            id: "held", rev: 3, kind: .prompt, parts: [.text("draft")], state: .unknown,
            createdAt: at, updatedAt: at)
        snapshot.inputs = [pending]
        snapshot.session.queuePaused = .init(inputID: "other", reason: .deliveryUnknown)
        #expect(project(snapshot).sendingMessages.first?.retryRevision == nil)
        snapshot.session.queuePaused = .init(reason: .deliveryUnknown)
        #expect(project(snapshot).sendingMessages.first?.retryRevision == nil)
        for reason: QueuePaused.Reason in [.exited, .sendFailed, "_other"] {
            snapshot.session.queuePaused = .init(inputID: pending.id, reason: reason)
            #expect(project(snapshot).sendingMessages.first?.retryRevision == nil)
        }
        snapshot.session.queuePaused = .init(inputID: "held", reason: .deliveryUnknown)
        #expect(project(snapshot).sendingMessages.first?.retryRevision == 3)
        snapshot.session.queuePaused = nil
        let released = project(snapshot)
        #expect(released.sendingMessages.first?.retryRevision == nil)
        #expect(released.sendingMessages.first?.failure != nil)
        pending.state = .failed
        pending.error = .init(name: "attachment_unavailable", message: "expired")
        snapshot.inputs = [pending]
        #expect(project(snapshot).sendingMessages.isEmpty)
        snapshot.session.queuePaused = .init(inputID: pending.id, reason: .sendFailed)
        pending.retryable = false
        snapshot.inputs = [pending]
        #expect(project(snapshot).sendingMessages.isEmpty)
        pending.retryable = true
        snapshot.inputs = [pending]
        for reason: QueuePaused.Reason in [.exited, .deliveryUnknown, "_other"] {
            snapshot.session.queuePaused = .init(inputID: pending.id, reason: reason)
            #expect(project(snapshot).sendingMessages.first?.retryRevision == nil)
        }
        snapshot.session.queuePaused = .init(inputID: pending.id, reason: .sendFailed)
        let failed = project(snapshot)
        #expect(failed.sendingMessages.first?.failure?.reason == .attachmentExpired)
        #expect(failed.sendingMessages.first?.retryRevision == 3)
        #expect(failed.queuedInputs.isEmpty)
    }

    @Test func distinguishesMissingAndUntestedAgentVersionsWhenPromptIsWithheld() throws {
        var snapshot = try firstSnapshot(MockHubFixture.loadDefault())
        let prompt = "session.prompt@1"
        snapshot.session.agent.support = .untested
        snapshot.session.capabilities = [:]
        snapshot.session.withheld = [.init(capability: prompt, reasons: ["external_session", "version_unknown"])]
        let unknown = project(snapshot).header
        #expect(unknown.capabilities.hasChat)
        #expect(!unknown.canSendPrompt)
        #expect(unknown.capabilities.promptRestriction == .versionUnknown)

        snapshot.session.withheld = [.init(capability: prompt, reasons: ["untested_version"])]
        #expect(project(snapshot).header.capabilities.promptRestriction == .untestedVersion)
        snapshot.session.withheld = [.init(capability: prompt, reasons: ["unsupported_version"])]
        #expect(project(snapshot).header.capabilities.promptRestriction == .readOnly)
        snapshot.session.withheld = [.init(capability: prompt, reasons: ["future_reason"])]
        #expect(project(snapshot).header.capabilities.promptRestriction == .readOnly)
        snapshot.session.capabilities = [prompt: [:]]
        snapshot.session.withheld = nil
        #expect(project(snapshot).header.capabilities.promptRestriction == nil)
    }

    @Test func keepsReadOnlyChatAndExposesPausedInputsWithoutSteeringUnknownDelivery() throws {
        let fixture = try MockHubFixture.loadDefault()
        var snapshot = try firstSnapshot(fixture)
        let prompt = "session.prompt@1"
        snapshot.session.capabilities = Capabilities()
        snapshot.session.withheld = [.init(capability: prompt, reasons: ["untested_version"])]
        snapshot.session.queuePaused = QueuePaused(reason: .deliveryUnknown)
        let at = snapshot.session.createdAt
        snapshot.inputs = [
            PendingInput(
                id: "unknown", rev: 1, kind: .prompt, parts: [.text("test draft")], state: .unknown, createdAt: at,
                updatedAt: at)
        ]
        let view = project(snapshot)
        #expect(view.header.capabilities.hasChat)
        #expect(!view.header.canSendPrompt)
        #expect(view.header.capabilities.promptRestriction == .untestedVersion)
        #expect(view.header.queuePause == .awaitsResend)
        #expect(view.queuedInputs.isEmpty)
        #expect(view.sendingMessages.first?.failure?.reason == .unconfirmed(agent: view.header.agentName))
        #expect(!view.canResumeFirstQueuedInput)

        snapshot.session.withheld = [.init(capability: prompt, reasons: ["not_supported_by_agent"])]
        #expect(!project(snapshot).header.capabilities.hasChat)

        snapshot.session.withheld = nil
        #expect(project(snapshot).header.capabilities.hasChat)
        #expect(project(snapshot).header.capabilities.promptRestriction == .readOnly)
    }

    @Test func aPausedQueueIsShownOnlyWhileItHoldsSomething() throws {
        let fixture = try MockHubFixture.loadDefault()
        var snapshot = try firstSnapshot(fixture)
        let at = snapshot.session.createdAt
        snapshot.session.queuePaused = QueuePaused(reason: .exited)
        snapshot.inputs = []
        let empty = project(snapshot)
        #expect(empty.header.queuePause == .paused)
        #expect(!empty.canResumeFirstQueuedInput)

        snapshot.inputs = [
            PendingInput(
                id: "inp-held", rev: 1, kind: .prompt, parts: [.text("next")], state: .queued, position: 1,
                createdAt: at, updatedAt: at)
        ]
        #expect(project(snapshot).canResumeFirstQueuedInput)

        // A final failure with no retryable input leaves the queue itself available to resume.
        let reasons: [(QueuePaused.Reason, SessionQueuePause)] = [
            (.sendFailed, .paused), (.deliveryUnknown, .awaitsResend),
            (.exited, .paused), (.init(rawValue: "_later"), .paused),
        ]
        for (reason, said) in reasons {
            snapshot.session.queuePaused = QueuePaused(reason: reason)
            #expect(project(snapshot).header.queuePause == said)
            #expect(project(snapshot).canResumeFirstQueuedInput == (said == .paused))
        }
    }

    @Test func sendingAndInitialStartupInputsProjectIntoConversationNotQueue() throws {
        let fixture = try MockHubFixture.loadDefault()
        var snapshot = try firstSnapshot(fixture)
        let at = snapshot.session.createdAt
        snapshot.turns = []
        snapshot.items = []
        snapshot.interactions = []
        snapshot.session.queuePaused = nil

        // 1. Sending prompt goes into conversation timeline, not composer queue.
        snapshot.session.state.presence = .live
        snapshot.session.state.activity = .idle
        snapshot.inputs = [
            PendingInput(
                id: "inp-sending", rev: 1, kind: .prompt, parts: [.text("hello")], state: .sending,
                createdAt: at, updatedAt: at)
        ]
        let sendingView = project(snapshot)
        #expect(sendingView.sendingMessages.map(\.text) == ["hello"])
        #expect(sendingView.queuedInputs.isEmpty)

        // 2. First prompt queued only because a new session is still starting also goes into conversation.
        snapshot.session.state.presence = .starting
        snapshot.inputs = [
            PendingInput(
                id: "inp-boot", rev: 1, kind: .prompt, parts: [.text("boot hello")], state: .queued,
                position: 1, createdAt: at, updatedAt: at)
        ]
        let bootView = project(snapshot)
        #expect(bootView.sendingMessages.map(\.text) == ["boot hello"])
        #expect(bootView.queuedInputs.isEmpty)
        #expect(bootView.header.isStarting)
        #expect(!sendingView.header.isStarting)

        // 3. Confirmed user_message deduplicates the sending bubble cleanly.
        snapshot.session.state.presence = .live
        snapshot.turns = [
            Turn(id: "t1", pos: 1, initiator: Actor(kind: .user), status: .running, startedAt: at)
        ]
        snapshot.items = [
            Item(
                id: "item-u1",
                turn: "t1",
                pos: 1,
                rev: 1,
                actor: Actor(kind: .user),
                createdAt: at,
                updatedAt: at,
                final: true,
                fallback: "hello",
                body: .userMessage(
                    ItemBody.UserMessage(text: "hello", inputID: "inp-sending", origin: .client)
                ),
                source: ItemSource(decoder: "test", decoderVersion: "1", channel: "native")
            )
        ]
        snapshot.inputs = [
            PendingInput(
                id: "inp-sending", rev: 2, kind: .prompt, parts: [.text("hello")], state: .sending,
                createdAt: at, updatedAt: at),
            PendingInput(
                id: "inp-queued", rev: 1, kind: .prompt, parts: [.text("follow up")], state: .queued,
                position: 1, createdAt: at, updatedAt: at),
        ]
        snapshot.session.state.activity = .working
        let workingView = project(snapshot)
        #expect(!workingView.header.isStarting)
        #expect(workingView.turns.first?.activity?.kind == .think)
        #expect(workingView.turns.first?.activity?.since == at.rawValue)
        #expect(workingView.sendingMessages.isEmpty)
        #expect(workingView.turns.first?.scrollID == sendingView.sendingMessages.first?.scrollID)
        #expect(workingView.queuedInputs.map(\.id) == ["inp-queued"])
    }

    /// Written under a running turn, a message goes from the composer to the queue and from there to the conversation:
    /// it does not show up in the conversation first.
    @Test func aMessageWrittenIntoTheAgentsQueueStandsThereFromTheStart() throws {
        let fixture = try MockHubFixture.loadDefault()
        var snapshot = try firstSnapshot(fixture)
        let started = Timestamp(rawValue: "2026-12-07T01:00:00.000Z")
        let sent = Timestamp(rawValue: "2026-12-07T01:00:05.000Z")
        snapshot.items = []
        snapshot.interactions = []
        snapshot.session.queuePaused = nil
        snapshot.session.state.presence = .live
        snapshot.session.state.activity = .working
        snapshot.turns = [Turn(id: "t1", pos: 1, initiator: Actor(kind: .user), status: .running, startedAt: started)]
        func input(_ id: String, _ state: InputState, native: Bool? = nil, at: Timestamp? = nil) -> PendingInput {
            PendingInput(
                id: id, rev: 1, kind: .prompt, parts: [.text(id)], state: state,
                position: state == .queued ? 1 : nil, native: native, createdAt: at ?? sent, updatedAt: sent)
        }

        snapshot.inputs = [input("next", .sending), input("first", .queued, native: true)]
        let written = project(snapshot)
        #expect(written.sendingMessages.isEmpty)
        #expect(written.queuedInputs.map(\.id) == ["first", "next"])
        #expect(written.queuedInputs.map(\.editable) == [true, false])
        #expect(written.queuedInputs.last?.canSteer == false)

        snapshot.inputs = [input("next", .sending, native: true)]
        #expect(project(snapshot).sendingMessages.map(\.id) == ["next"])
        #expect(project(snapshot).queuedInputs.isEmpty)

        // The one that began the running turn is older than it.
        snapshot.inputs = [input("next", .sending, at: started)]
        #expect(project(snapshot).sendingMessages.map(\.id) == ["next"])
        #expect(project(snapshot).queuedInputs.isEmpty)
    }

    @Test func anEndedTurnStaysFoldedWhileTheNextMessageIsOnItsWay() throws {
        let fixture = try MockHubFixture.loadDefault()
        var snapshot = try firstSnapshot(fixture)
        let at = snapshot.session.createdAt
        snapshot.items = []
        snapshot.interactions = []
        snapshot.session.archivedAt = nil
        snapshot.session.state.presence = .live
        snapshot.session.state.activity = .working
        snapshot.session.state.error = nil
        snapshot.turns = [
            Turn(id: "t1", pos: 1, initiator: Actor(kind: .user), status: .running, startedAt: at)
        ]
        var view = project(snapshot)
        #expect(view.header.isWorking)
        #expect(TimelineTurn.liveID(in: view.turns, isWorking: view.header.isWorking) == "t1")

        snapshot.turns = [
            Turn(
                id: "t1", pos: 1, initiator: Actor(kind: .user), status: .completed, startedAt: at, endedAt: at)
        ]
        view = project(snapshot)
        #expect(view.header.isWorking)
        #expect(TimelineTurn.liveID(in: view.turns, isWorking: view.header.isWorking) == nil)
    }

    @Test func errorsUseStableNamesAndDoNotShowDriverDiagnostics() {
        let names: [(CoveErrorName, CoveActionErrorKind)] = [
            (.launchFailed, .launchFailed),
            (.agentUnavailable, .agentUnavailable),
            (.worktreeCreatedSessionFailed, .worktreeCreatedSessionFailed),
            (.gitFailed, .gitFailed),
            (.branchExists, .branchExists),
        ]
        for (name, presentation) in names {
            let error = CoveCallError.rpc(
                .init(
                    code: -32000, message: "private driver output", rawData: .object(["name": .string(name.rawValue)])))
            #expect(error.presentation == presentation)
            #expect(!error.localizedDescription.contains("private driver output"))
        }
        #expect(CoveCallError.disconnected.presentation == .disconnected)
        #expect(CoveCallError.timedOut.presentation == .timedOut)
    }

    /// A removed device's session as the hub closes it: exited and archived, its card cancelled, the input that was
    /// being typed `unknown`, its queue paused. It reads as an archived session; left as the node last shipped it, the
    /// input would still show as being sent.
    @Test func aSessionClosedByItsDevicesRemovalReadsAsArchived() throws {
        let fixture = try MockHubFixture.loadDefault()
        var snapshot = try firstSnapshot(fixture)
        let at = snapshot.session.createdAt
        let typing = PendingInput(
            id: "typing", rev: 1, kind: .prompt, parts: [.text("typing")], state: .sending, createdAt: at, updatedAt: at
        )
        let queued = PendingInput(
            id: "queued", rev: 1, kind: .prompt, parts: [.text("queued")], state: .queued, position: 1, createdAt: at,
            updatedAt: at)
        snapshot.session.archivedAt = at
        snapshot.inputs = [typing, queued]
        #expect(project(snapshot).sendingMessages.map(\.id) == ["typing"])

        var unknown = typing
        unknown.state = .unknown
        snapshot.inputs = [unknown, queued]
        snapshot.session.state.presence = .exited
        snapshot.session.state.activity = .idle
        snapshot.session.run = nil
        snapshot.session.resumable = true
        snapshot.session.queuePaused = QueuePaused(reason: .exited)
        snapshot.interactions = snapshot.interactions.map { interaction in
            var cancelled = interaction
            cancelled.state = .cancelled
            return cancelled
        }
        let view = project(snapshot)
        #expect(view.header.isArchived)
        #expect(view.header.isResumable)
        #expect(view.header.dotState == SessionDotState.none)
        #expect(!view.header.isWorking)
        #expect(view.pendingCard == nil)
        #expect(view.sendingMessages.isEmpty)
    }

    /// The same fixture session on every run: a dictionary's order changes from one process to the next.
    private func firstSnapshot(_ fixture: MockHubFixture) throws -> SessionSnapshot {
        try #require(fixture.abpSnapshots.min { $0.key < $1.key }?.value)
    }

    private func project(_ snapshot: SessionSnapshot) -> ProjectedSessionDetail {
        SessionProjector.project(
            domainID: "fixture-hub",
            sessionID: snapshot.session.id,
            snapshot: snapshot,
            coveSession: nil,
            status: nil,
            streamedTexts: [:],
            deviceName: "Fixture",
            deviceOnline: true,
            domainReachable: true
        )
    }
}
