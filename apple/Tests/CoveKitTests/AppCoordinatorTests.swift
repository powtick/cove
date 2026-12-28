import AgentBridgeKit
import Foundation
import Testing

@testable import CoveKit

@Suite("AppCoordinator")
struct AppCoordinatorTests {
    @Test(.timeLimit(.minutes(1)))
    @MainActor
    func archivedSessionExplainsRestoreLimitsAndOffersMatchingServices() async throws {
        let fixture = try MockHubFixture.loadDefault()
        let server = CoordinatorMockServer(fixture: fixture)
        let coordinator = AppCoordinator(
            credentialStore: InMemoryCredentialStore(), configStore: .inMemory(),
            wsTransport: CoordinatorMockTransport(server: server))
        let record = try fixture.makeDomainRecord()
        try await coordinator.attachFixtureDomain(record, token: "tok-1")
        let domain = try #require(coordinator.appStore.domain(id: record.id))
        let archived = try #require(fixture.sessions.first(where: { $0.archivedAt != nil }))
        while domain.sessions[archived.summary.id] == nil || domain.devices[archived.device]?.node == nil {
            try Task.checkCancellation()
            await Task.yield()
        }
        let id = ScopedSessionID(domainID: record.id, sessionID: archived.summary.id)
        let closed = try #require(coordinator.detailModel(for: id))
        closed.resumePreview = SessionResumePreview(
            needs: .ready, branch: nil, deviceOnline: false, serviceRemoved: false)
        #expect(closed.resumeBlock == .deviceOffline)
        #expect(closed.offersRestore)

        func provider(_ id: String, agent: String) -> Provider {
            Provider(id: id, name: id, agent: agent, configText: "", createdAt: archived.openedAt, version: 1)
        }
        domain.replaceServices(
            [
                provider("match", agent: archived.summary.agent.id), provider("other", agent: "other-agent"),
            ], cursor: nil)
        let removed = SessionResumePreview(needs: .ready, branch: nil, deviceOnline: true, serviceRemoved: true)
        closed.resumePreview = removed
        #expect(closed.resumeBlock == nil && closed.offersRestore)
        #expect(closed.modelMenuTarget?.providers == ["match"])
        #expect(!closed.canRestore)
        #expect(await !closed.resumeSession())
        #expect(await server.sessionResumeCallCount == 0)
        closed.modelMenu.select(ModelSelection(service: "match", model: "team/demo", effort: "high"))
        #expect(closed.canRestore)
        #expect(await closed.resumeSession())
        #expect(await server.resumeService == .string("match"))
        #expect(await server.resumeConfig == .object(["model": .string("team/demo"), "effort": .string("high")]))
        closed.resumePreview = removed
        closed.modelMenu.select(ModelSelection(service: nil, model: "native", effort: nil))
        #expect(await closed.resumeSession())
        #expect(await server.resumeService == .null)
        #expect(await server.resumeConfig == .object(["model": .string("native")]))
        closed.resumePreview = removed
        #expect(!closed.canRestore)
        #expect(await !closed.resumeSession())
        #expect(await server.sessionResumeCallCount == 2)
        await closed.loadResumePreview()
        #expect(closed.resumeBlock == .unsupported)
        #expect(!closed.offersRestore && closed.failure == nil)
        domain.replaceDevices([], cursor: Cursor(epoch: 1, seq: 2))
        #expect(closed.resumeBlock == .deviceRemoved)
        #expect(!closed.offersRestore)
        await coordinator.releaseDetailModel(for: id)
    }

    /// An older hub, or one with the module off, refuses the whole subscription for one topic it does not have.
    @Test(.timeLimit(.minutes(1)))
    @MainActor
    func aHubWithoutAModuleIsNotAskedForItsTopics() async throws {
        var fixture = try MockHubFixture.loadDefault()
        fixture.hello.modules = [.push]
        let server = CoordinatorMockServer(fixture: fixture)
        let coordinator = AppCoordinator(
            credentialStore: InMemoryCredentialStore(), configStore: .inMemory(),
            wsTransport: CoordinatorMockTransport(server: server))
        try await coordinator.attachFixtureDomain(try fixture.makeDomainRecord(), token: "tok-1")
        while !(await server.watchedTopics.contains("sessions")) {
            try Task.checkCancellation()
            await Task.yield()
        }
        #expect(await !server.watchedTopics.contains("tasks"))
        #expect(coordinator.appStore.hasModule(.push))
        #expect(!coordinator.appStore.hasModule(.automations))
        let domain = try #require(coordinator.appStore.domains.first)

        /// The connection that follows the hub's restart, once its topics are settled.
        func reconnected(with modules: [HubModule]) async throws -> Set<String> {
            await server.restart(with: modules)
            await coordinator.retryDomain(id: domain.id)
            // What was subscribed to before comes back first, then what is new.
            let last = modules.contains(.plugins) ? "plugins" : modules.contains(.automations) ? "tasks" : "sessions"
            while !(await server.watchedTopics.contains(last)) {
                try Task.checkCancellation()
                await Task.yield()
            }
            return Set(await server.watchedTopics)
        }
        // Switched on later, it is read and subscribed to without the app starting again.
        #expect(try await reconnected(with: [.push, .automations]).contains("tasks"))
        #expect(!domain.tasks.isEmpty)
        // Switched off, its topic does not take the other subscriptions down with it.
        #expect(try await !reconnected(with: [.push]).contains("tasks"))
        #expect(try await reconnected(with: [.push, .automations]).contains("tasks"))
        // The plugins come and go the same way.
        #expect(try await reconnected(with: [.push, .automations, .plugins]).contains("plugins"))
        #expect(!domain.plugins.items.isEmpty)
        #expect(try await !reconnected(with: [.push, .automations]).contains("plugins"))
    }

    @Test(.timeLimit(.minutes(1)))
    @MainActor
    func coordinatorBootstrapsTopicsHostsPaginationDrafts() async throws {
        let fixture = try MockHubFixture.loadDefault()
        let config = LocalConfigStore.inMemory()
        let server = CoordinatorMockServer(fixture: fixture)
        let coordinator = AppCoordinator(
            credentialStore: InMemoryCredentialStore(),
            configStore: config,
            wsTransport: CoordinatorMockTransport(server: server)
        )

        let record = try fixture.makeDomainRecord()
        try await coordinator.attachFixtureDomain(record, token: "tok-1")

        while true {
            try Task.checkCancellation()
            let watched = await server.watchedTopics
            let hostsFetched = await server.hostsListCallCount
            if watched.contains("sessions"),
                hostsFetched >= 1,
                let domain = coordinator.appStore.domain(id: record.id),
                domain.sessions.count == fixture.sessions.count,
                !domain.workspaces.isEmpty, !domain.hosts.isEmpty
            {
                break
            }
            await Task.yield()
        }

        // Archived pagination fetched all archived sessions from fixture.
        let tree = coordinator.appStore.mergedSessionTree()
        #expect(!tree.repositories.isEmpty)
        let expectedArchived = fixture.sessions.filter { $0.archivedAt != nil }.count
        #expect(tree.archived.count == expectedArchived)

        // `hosts/list` populated launch config options and terminal-only detection without agent-name checks.
        let domain = try #require(coordinator.appStore.domain(id: record.id))
        let deviceOptions = NewSessionWorld(domain: domain).devices
        let firstDevice = try #require(deviceOptions.first { $0.agents.contains(where: \.isTerminalOnly) })
        let chatAgents = firstDevice.agents.filter { !$0.isTerminalOnly }
        let terminalAgents = firstDevice.agents.filter(\.isTerminalOnly)
        #expect(!chatAgents.isEmpty)
        #expect(!terminalAgents.isEmpty)
        #expect(chatAgents.first?.launchConfig.contains(where: { $0.id == "model" }) == true)
        #expect(chatAgents.first?.launchConfig.contains(where: { $0.id == "mode" }) == true)

        // Live `hosts/changed` notification updates host reachability dynamically.
        var updatedHost = try #require(fixture.hosts.first)
        let hostDevice = try #require(fixture.devices.first { $0.node?.hostID == updatedHost.host.id })
        updatedHost.status = .unreachable
        try await server.pushHostChanged(updatedHost)
        for _ in 0..<80 {
            if NewSessionWorld(domain: domain).devices.first(where: { $0.deviceID == hostDevice.id })?.online
                == false
            {
                break
            }
            await Task.yield()
        }
        let afterOffline = NewSessionWorld(domain: domain).devices.first(where: { $0.deviceID == hostDevice.id })
        #expect(afterOffline?.online == false)

        // Draft persistence across detail release/reopen.
        let firstSession = try #require(fixture.sessions.first)
        let scoped = ScopedSessionID(domainID: record.id, sessionID: firstSession.summary.id)
        let detail = try #require(coordinator.detailModel(for: scoped))
        let position = SessionReadingPosition(rowID: "turn-3", offset: -83.5, followsBottom: false)
        detail.readingPosition = position
        detail.shownAnswer = "turn-9"
        detail.draftText = "keep this draft"
        await coordinator.releaseDetailModel(for: scoped)

        let reloaded = try #require(coordinator.detailModel(for: scoped))
        #expect(reloaded.draftText == "keep this draft")
        #expect(reloaded !== detail)
        #expect(reloaded.readingPosition == position)
        #expect(reloaded.shownAnswer == "turn-9")
        let other = ScopedSessionID(domainID: record.id, sessionID: "another")
        let unrelated = try #require(coordinator.detailModel(for: other))
        #expect(unrelated.readingPosition == nil)
        let following = SessionReadingPosition(rowID: "turn-8", offset: 0, followsBottom: true)
        reloaded.readingPosition = following
        await coordinator.releaseDetailModel(for: scoped)
        #expect(coordinator.detailModel(for: scoped)?.readingPosition == following)

        func project(_ id: String, device: String = "node") -> RepositoryGroup {
            RepositoryGroup(
                id: id, domainID: record.id, deviceID: device, deviceName: device,
                workspaceID: id, repoName: id, branches: [])
        }
        let projects = [project("busy"), project("empty"), project("offline", device: "away")]
        let reordered = MergedSessionTree(repositories: projects, archived: [])
        #expect(reordered.filtered(query: "EMP").repositories.map(\.repoName) == ["empty"])
        #expect(await coordinator.removeProject(projects[0])?.reason == .openSessions(2))
        #expect(await coordinator.removeProject(projects[1]) == nil)
        #expect(await coordinator.removeProject(projects[2])?.reason == .offline)
    }

    @Test
    @MainActor
    func pairDomainProbesExchangesCodeAndSelectsTheJoinedDomain() async throws {
        let fixture = try MockHubFixture.loadDefault()
        let code = "cvt_one_time"
        let domainName = "Workshop"
        let server = CoordinatorMockServer(fixture: fixture)
        let record = try fixture.makeDomainRecord()
        let transport = PairingHTTPTransport(hello: fixture.hello, domainName: domainName, credential: "cvc_paired")
        let coordinator = AppCoordinator(
            credentialStore: InMemoryCredentialStore(),
            configStore: LocalConfigStore.inMemory(),
            wsTransport: CoordinatorMockTransport(server: server),
            httpTransport: transport
        )

        let target = ConnectTarget(
            hubID: record.id,
            addrs: record.addresses,
            fingerprint: record.fingerprint.base64,
            code: code
        )
        let outcome = try await coordinator.pairDomain(connectLink: ConnectLink.format(target))
        #expect(outcome == .joined(domainID: record.id))
        #expect(try await coordinator.domainStore.credential(for: record.id)?.token == "cvc_paired")
        #expect(coordinator.appStore.domain(id: record.id) != nil)
        #expect(coordinator.appStore.selectedDomainID == record.id)

        // Pairing the same link again switches to the existing domain without exchanging the code.
        let again = try await coordinator.pairDomain(connectLink: ConnectLink.format(target))
        #expect(again == .alreadyJoined(domainID: record.id))

        // A link made by a newer hub asks for an app update instead of attempting requests.
        let newerLink =
            "cove://connect?v=2&hub=\(record.id)&fp=\(record.fingerprint.base64)&addr=\(record.addresses[0])"
        await #expect(throws: AppCoordinator.PairingFailure.newerLink) {
            _ = try await coordinator.pairDomain(connectLink: newerLink)
        }
    }

    /// The page that asked goes as soon as the domain is in the list, and takes its task with it.
    @Test(.timeLimit(.minutes(1)))
    @MainActor
    func pairDomainConnectsThoughTheTaskThatAskedWasCancelled() async throws {
        let fixture = try MockHubFixture.loadDefault()
        let server = CoordinatorMockServer(fixture: fixture)
        let record = try fixture.makeDomainRecord()
        let transport = PairingHTTPTransport(hello: fixture.hello, domainName: "Workshop", credential: "cvc_paired")
        let coordinator = AppCoordinator(
            credentialStore: InMemoryCredentialStore(),
            configStore: LocalConfigStore.inMemory(),
            wsTransport: CoordinatorMockTransport(server: server),
            httpTransport: transport
        )
        let link = ConnectLink.format(
            ConnectTarget(
                hubID: record.id, addrs: record.addresses, fingerprint: record.fingerprint.base64, code: "cvt_one_time")
        )
        let asked = Task { try await coordinator.pairDomain(connectLink: link) }
        await transport.onPair { asked.cancel() }
        #expect(try await asked.value == .joined(domainID: record.id))
        while !(await server.watchedTopics.contains("sessions")) {
            try Task.checkCancellation()
            await Task.yield()
        }
        #expect(coordinator.appStore.domain(id: record.id)?.isReachable == true)
    }

    @Test
    @MainActor
    func pairDomainStopsBeforeTheCodeWhenTheProbeIsNotCompatible() async throws {
        let fixture = try MockHubFixture.loadDefault()
        let record = try fixture.makeDomainRecord()
        let transport = PairingHTTPTransport(hello: fixture.hello, domainName: "Workshop", credential: "cvc_paired")
        let coordinator = AppCoordinator(
            credentialStore: InMemoryCredentialStore(),
            configStore: LocalConfigStore.inMemory(),
            wsTransport: CoordinatorMockTransport(server: CoordinatorMockServer(fixture: fixture)),
            httpTransport: transport
        )
        let target = ConnectTarget(
            hubID: record.id, addrs: record.addresses, fingerprint: record.fingerprint.base64, code: "cvt_one_time")
        let link = ConnectLink.format(target)

        await transport.setProbe(fingerprintMismatch: true)
        await #expect(throws: AppCoordinator.PairingFailure.notThisDomain) {
            _ = try await coordinator.pairDomain(connectLink: link)
        }
        #expect(await transport.requests() == ["GET /auth/info"])
        await transport.reset()

        await transport.setProbe(hubID: "0190a8f0-0000-7000-8000-0000000000bb", fingerprintMismatch: false)
        await #expect(throws: AppCoordinator.PairingFailure.notThisDomain) {
            _ = try await coordinator.pairDomain(connectLink: link)
        }
        #expect(await transport.requests() == ["GET /auth/info"])
        await transport.reset()

        await transport.setProbe(hubID: record.id, setupDone: false)
        await #expect(throws: AppCoordinator.PairingFailure.setupIncomplete) {
            _ = try await coordinator.pairDomain(connectLink: link)
        }
        #expect(await transport.requests() == ["GET /auth/info"])
        await transport.reset()

        await transport.setProbe(setupDone: true, minIOS: "99.0.0")
        await #expect(throws: AppCoordinator.PairingFailure.clientOutdated(minVersion: "99.0.0")) {
            _ = try await coordinator.pairDomain(connectLink: link)
        }
        #expect(await transport.requests() == ["GET /auth/info"])
        #expect(await transport.requests().contains("POST /auth/pair") == false)
    }

    @Test
    @MainActor
    func pairDomainMapsCodeAndRateLimitFailures() async throws {
        let fixture = try MockHubFixture.loadDefault()
        let record = try fixture.makeDomainRecord()
        let transport = PairingHTTPTransport(hello: fixture.hello, domainName: "Workshop", credential: "cvc_paired")
        let coordinator = AppCoordinator(
            credentialStore: InMemoryCredentialStore(),
            configStore: LocalConfigStore.inMemory(),
            wsTransport: CoordinatorMockTransport(server: CoordinatorMockServer(fixture: fixture)),
            httpTransport: transport
        )
        let target = ConnectTarget(
            hubID: record.id, addrs: record.addresses, fingerprint: record.fingerprint.base64, code: "cvt_one_time")
        let link = ConnectLink.format(target)

        await transport.setPairError(status: 409, name: "code_invalid")
        await #expect(throws: AppCoordinator.PairingFailure.codeInvalid) {
            _ = try await coordinator.pairDomain(connectLink: link)
        }
        await transport.reset()

        await transport.setPairError(status: 409, name: "code_expired")
        await #expect(throws: AppCoordinator.PairingFailure.codeInvalid) {
            _ = try await coordinator.pairDomain(connectLink: link)
        }
        await transport.reset()

        await transport.setPairError(status: 429, name: "rate_limited", retryAfter: 7)
        await #expect(throws: AppCoordinator.PairingFailure.rateLimited(retryAfterS: 7)) {
            _ = try await coordinator.pairDomain(connectLink: link)
        }
        #expect(await transport.requests() == ["GET /auth/info", "POST /auth/pair"])
    }

    @Test
    @MainActor
    func pairDomainNeedsTheCodeBeforeAnyRequest() async throws {
        let fixture = try MockHubFixture.loadDefault()
        let record = try fixture.makeDomainRecord()
        let transport = PairingHTTPTransport(hello: fixture.hello, domainName: "Workshop", credential: "cvc_paired")
        let coordinator = AppCoordinator(
            credentialStore: InMemoryCredentialStore(),
            configStore: LocalConfigStore.inMemory(),
            wsTransport: CoordinatorMockTransport(server: CoordinatorMockServer(fixture: fixture)),
            httpTransport: transport
        )
        let target = ConnectTarget(
            hubID: record.id, addrs: record.addresses, fingerprint: record.fingerprint.base64, code: nil)
        await #expect(throws: AppCoordinator.PairingFailure.invalidLink) {
            _ = try await coordinator.pairDomain(connectLink: ConnectLink.format(target))
        }
        #expect(await transport.requests().isEmpty)
    }

    @Test
    @MainActor
    func pairDomainRepairsAnUnreadableCredentialInPlace() async throws {
        let fixture = try MockHubFixture.loadDefault()
        let record = try fixture.makeDomainRecord()
        let transport = PairingHTTPTransport(hello: fixture.hello, domainName: "Workshop", credential: "cvc_paired")
        let store = InMemoryCredentialStore()
        let coordinator = AppCoordinator(
            credentialStore: store,
            configStore: LocalConfigStore.inMemory(),
            wsTransport: CoordinatorMockTransport(server: CoordinatorMockServer(fixture: fixture)),
            httpTransport: transport
        )
        await store.saveDomain(record)
        await store.saveCredential(DomainCredential(token: "cvc_old"), domainID: record.id)
        await coordinator.attachDomain(record, credential: DomainCredential(token: "cvc_old"), connect: false)
        let original = try #require(coordinator.appStore.domain(id: record.id))
        original.credentialUnreadable = true

        let target = ConnectTarget(
            hubID: record.id, addrs: record.addresses, fingerprint: record.fingerprint.base64, code: "cvt_one_time")
        let outcome = try await coordinator.pairDomain(connectLink: ConnectLink.format(target))

        #expect(outcome == .joined(domainID: record.id))
        #expect(await store.loadCredential(domainID: record.id)?.token == "cvc_paired")
        let repaired = try #require(coordinator.appStore.domain(id: record.id))
        #expect(repaired === original)
        #expect(!repaired.credentialUnreadable)
        #expect(repaired.record.clientID == record.clientID)
        #expect(repaired.record.deviceID == record.deviceID)
        #expect(await transport.lastPairBody()?.client.clientID == record.clientID)
    }

    @Test
    @MainActor
    func credentialRevokedRemovesTheDomainAndItsCredential() async throws {
        let fixture = try MockHubFixture.loadDefault()
        let server = CoordinatorMockServer(fixture: fixture)
        let store = InMemoryCredentialStore()
        let coordinator = AppCoordinator(
            credentialStore: store,
            configStore: LocalConfigStore.inMemory(),
            wsTransport: CoordinatorMockTransport(server: server)
        )
        let record = try fixture.makeDomainRecord()
        try await coordinator.attachFixtureDomain(record, token: "tok-1")
        for _ in 0..<150 {
            if coordinator.appStore.domain(id: record.id)?.isReachable == true { break }
            await Task.yield()
        }
        await server.pushClosing(reason: "credential_revoked")
        for _ in 0..<200 {
            if coordinator.appStore.domain(id: record.id) == nil { break }
            await Task.yield()
        }
        #expect(coordinator.appStore.domain(id: record.id) == nil)
        #expect(await store.loadCredential(domainID: record.id) == nil)
        #expect(await store.loadDomains().isEmpty)
    }

    @Test(.timeLimit(.minutes(1)))
    @MainActor
    func resultUnknownDoesNotReplayAndSettlesViaRequestGet() async throws {
        let fixture = try MockHubFixture.loadDefault()
        let h = try await MenuHarness.connected()
        let coordinator = h.coordinator
        let record = try fixture.makeDomainRecord()
        let server = h.server

        // 1. `_cove/session/create` returns `result_unknown { request_id }`: never auto-replayed, draft preserved.
        await coordinator.persistDraft("ship it safely", key: LocalPreferences.newSessionDraftKey)
        await server.setUnknownOnCreate(
            true,
            sequence: [
                RequestGetResult(state: .dispatched, op: CoveOps.sessionCreate.name),
                RequestGetResult(
                    state: .done,
                    op: CoveOps.sessionCreate.name,
                    result: .object(["session": .object(["id": .string("sess-settled-1")])])
                ),
            ]
        )

        let model = coordinator.newSession
        model.open(from: .home)
        let agent = try #require(model.agent?.id)
        #expect(model.canSend)
        #expect(await model.create() == nil)
        #expect(!model.canSend)
        #expect(await model.create() == nil)
        #expect(await server.sessionCreateCallCount == 1)
        #expect(coordinator.preferences.drafts[LocalPreferences.newSessionDraftKey] == "ship it safely")
        #expect(coordinator.unknownRequest?.operation == .createSession)
        #expect(coordinator.unknownRequest?.state == .unknown)

        // First `_cove/request/get` -> pending (`dispatched`).
        let firstCheck = await coordinator.checkUnknownRequest()
        #expect(firstCheck == nil)
        #expect(coordinator.unknownRequest?.state == .pending)
        #expect(await server.sessionCreateCallCount == 1)

        // Second `_cove/request/get` -> done with created session ID; clears banner and draft.
        let secondCheck = await coordinator.checkUnknownRequest()
        #expect(secondCheck == ScopedSessionID(domainID: record.id, sessionID: "sess-settled-1"))
        #expect(coordinator.unknownRequest == nil)
        #expect(coordinator.preferences.drafts[LocalPreferences.newSessionDraftKey] == nil)
        #expect(await server.sessionCreateCallCount == 1)
        #expect(await server.requestGetCallCount == 2)
        #expect(!model.hasDraft)
        #expect(coordinator.preferences.lastAgent == agent)

        // 2. `_cove/session/resume` on SessionDetailModel returning `result_unknown` settles to `.failed`.
        let archived = try #require(fixture.sessions.first(where: { $0.archivedAt != nil }))
        let detail = try #require(
            coordinator.detailModel(for: ScopedSessionID(domainID: record.id, sessionID: archived.summary.id))
        )
        await server.setUnknownOnResume(
            true,
            sequence: [
                RequestGetResult(
                    state: .failed,
                    op: CoveOps.sessionResume.name,
                    error: CoveErrorData(name: CoveErrorName.launchFailed.rawValue, message: "Agent process failed")
                )
            ]
        )

        let resumed = await detail.resumeSession()
        #expect(!resumed)
        #expect(await server.sessionResumeCallCount == 1)
        #expect(await server.resumeService == nil)
        #expect(detail.unknownRequest?.operation == .resumeSession)
        #expect(detail.unknownRequest?.state == .unknown)

        await detail.checkUnknownRequest()
        #expect(await server.sessionResumeCallCount == 1)
        if case .failed(let msg) = detail.unknownRequest?.state {
            #expect(msg == "Agent process failed")
        } else {
            Issue.record("Expected failed state from _cove/request/get")
        }
    }
}
