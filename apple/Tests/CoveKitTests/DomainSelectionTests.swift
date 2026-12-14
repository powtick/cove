import AgentBridgeKit
import Foundation
import Testing

@testable import CoveKit

@Suite(.timeLimit(.minutes(1)))
@MainActor
struct DomainSelectionTests {
    private struct TwoHubs: WebSocketTransport {
        let home: CoordinatorMockServer
        let work: CoordinatorMockServer

        func connect(url: URL, bearerToken: String, pinnedFingerprint: Fingerprint) async throws
            -> any WebSocketConnection
        {
            let isWork = url.host == "work.example.test"
            #expect(bearerToken == (isWork ? "work" : "home"))
            return try await CoordinatorMockTransport(server: isWork ? work : home).connect(
                url: url, bearerToken: bearerToken, pinnedFingerprint: pinnedFingerprint)
        }
    }

    @Test func bothSavedHubsKeepTheirConnectionsWhileOnlyTheSelectedOneReceivesEdits() async throws {
        let fixture = try MockHubFixture.loadDefault()
        let home = try fixture.makeDomainRecord()
        let work = DomainRecord(
            id: "0190a8f0-0000-7000-8000-000000000002", name: "Work",
            addresses: ["work.example.test:443"], fingerprint: home.fingerprint)
        let hubs = TwoHubs(home: CoordinatorMockServer(fixture: fixture), work: CoordinatorMockServer(fixture: fixture))
        var hello = fixture.hello
        hello.hub.id = work.id
        hello.hub.name = work.name
        var info = fixture.domain
        info.hubID = work.id
        info.name = work.name
        info.addrs = work.addresses
        try await hubs.work.reply(CoveOps.hello.name, with: hello)
        try await hubs.work.reply(
            CoveOps.domainGet.name,
            with: DomainGetResult(domain: info, cursor: .init(epoch: 1, seq: 1)))
        try await hubs.work.reply(
            CoveOps.profileGet.name, with: ProfileGetResult(profile: .init(name: "Kim"), avatarMaxBytes: 3072))

        let app = AppCoordinator(
            credentialStore: InMemoryCredentialStore(
                domains: [home, work],
                credentials: [home.id: .init(token: "home"), work.id: .init(token: "work")]),
            configStore: .inMemory(.init(selectedDomainID: work.id)), wsTransport: hubs)
        await app.start()
        #expect(app.appStore.selectedDomainID == work.id)
        for hub in [hubs.home, hubs.work] {
            while !(await hub.watchedTopics.contains("sessions")) {
                try Task.checkCancellation()
                await Task.yield()
            }
        }
        for runtime in app.runtimes.values { await runtime.profileRead?.value }
        #expect(app.appStore.currentDomain?.account.name == "Kim")
        #expect(app.appStore.domain(id: home.id)?.account.name == "Mira")
        #expect(app.appStore.domains.filter(\.isReachable).map(\.id) == [home.id, work.id])
        await app.selectDomain(home.id)
        await app.runtimes[home.id]?.profileRead?.value
        let method = CoveOps.profileUpdate.name
        try await hubs.home.reply(method, with: ProfileUpdateResult(profile: .init(name: "Home")))
        await app.saveName("Home", domainID: home.id)
        #expect(await hubs.home.calls[method]?.count == 1)
        #expect(await hubs.work.calls[method] == nil)
        #expect(await hubs.work.calls[CoveOps.hello.name]?.count == 1)
        #expect(await hubs.home.calls[CoveOps.hello.name]?.count == 1)
        #expect(app.appStore.domain(id: work.id)?.account.name == "Kim")
        await app.leaveDomain(domainID: work.id)
        #expect(app.appStore.domains.filter(\.isReachable).map(\.id) == [home.id])
        #expect(app.appStore.currentDomain?.account.name == "Home")
        await app.leaveDomain(domainID: home.id)
    }

    @Test func selectionScopesTheTreeLastSessionAndDraftEvenWhenIDsMatch() async throws {
        let h = try await MenuHarness.connected()
        let app = h.coordinator.appStore
        let other = DomainModel(
            record: DomainRecord(
                id: "second", name: h.domain.record.name, addresses: [],
                fingerprint: h.domain.record.fingerprint), now: { Date(timeIntervalSince1970: 10) })
        other.replaceDevices(h.server.fixture.devices, cursor: nil)
        other.replaceWorkspaces(h.server.fixture.workspaces, cursor: nil)
        other.replaceSessions(h.server.fixture.sessions, cursor: nil)
        app.upsert(other)
        #expect(app.selectedDomainID == h.domain.id)
        #expect(app.mergedSessionTree().repositories.allSatisfy { $0.domainID == h.domain.id })
        app.activeSessionID = h.detail.scopedID
        let draft = h.coordinator.newSession
        draft.open(from: .home)
        draft.draftText = "Still writing"
        draft.attachments = [h.photo]
        await h.coordinator.selectDomain(other.id)
        #expect(app.activeSessionID == nil && app.lastViewedSessionID == nil)
        #expect(draft.target?.domainID == other.id && draft.draftText == "Still writing")
        #expect(draft.attachments.isEmpty)
        let tree = app.mergedSessionTree()
        #expect(!tree.repositories.isEmpty && tree.repositories.allSatisfy { $0.domainID == other.id })
        #expect(tree.archived.allSatisfy { $0.scopedID.domainID == other.id })
        app.activeSessionID = ScopedSessionID(domainID: other.id, sessionID: h.detail.sessionID)
        await h.coordinator.selectDomain("missing")
        #expect(app.selectedDomainID == other.id)
        #expect(await h.coordinator.configStore.load().selectedDomainID == other.id)
        await h.coordinator.selectDomain(h.domain.id)
        #expect(app.lastViewedSessionID == h.detail.scopedID)
        #expect(draft.target?.domainID == h.domain.id)
        draft.attachments = [h.photo]
        await h.coordinator.leaveDomain(domainID: h.domain.id)
        #expect(draft.attachments.isEmpty && draft.draftText == "Still writing")
        #expect(draft.target?.domainID == other.id)
        #expect(app.selectedDomainID == other.id && app.lastViewedSessionID?.domainID == other.id)
        #expect(await h.coordinator.configStore.load().selectedDomainID == other.id)
        await h.coordinator.leaveDomain(domainID: other.id)
        #expect(app.selectedDomainID == nil && app.scopedDomains.isEmpty)
    }

    @Test func rememberedRoutesEndWithThePairingAndRequireALiveSession() throws {
        let fixture = try MockHubFixture.loadDefault()
        let record = try fixture.makeDomainRecord()
        let now: @Sendable () -> Date = { Date(timeIntervalSince1970: 10) }
        let home = DomainModel(record: record, now: now)
        let work = DomainModel(
            record: DomainRecord(id: "work", name: "Work", addresses: [], fingerprint: record.fingerprint), now: now)
        let session = try #require(fixture.sessions.first)
        let id = ScopedSessionID(domainID: work.id, sessionID: session.summary.id)
        work.replaceSessions([session], cursor: nil)
        let store = AppStore(domains: [home, work])
        store.rememberSessionRoute(.newSession)
        store.select(work.id)
        store.rememberSessionRoute(.session(id))
        store.select(home.id)
        store.removeDomain(id: work.id)
        #expect(store.restoreSessionRoute() == .newSession)

        let rejoined = DomainModel(record: work.record, now: now)
        rejoined.replaceSessions([session], cursor: nil)
        store.upsert(rejoined)
        store.select(rejoined.id)
        #expect(store.restoreSessionRoute() == nil)
        store.rememberSessionRoute(.session(id))
        store.select(home.id)
        store.select(rejoined.id)
        #expect(store.restoreSessionRoute() == .session(id))
        rejoined.replaceSessions([], cursor: nil)
        #expect(store.restoreSessionRoute() == nil)
        rejoined.replaceSessions([session], cursor: nil)
        #expect(store.restoreSessionRoute() == nil)
    }

    @Test func domainDotsIncludeOtherModulesAndPendingWins() async throws {
        let h = try await MenuHarness.connected()
        let other = DomainModel(
            record: DomainRecord(
                id: "other", name: "Other", addresses: [],
                fingerprint: h.domain.record.fingerprint), now: { Date(timeIntervalSince1970: 10) })
        h.coordinator.appStore.upsert(other)
        #expect(other.domainMenuDot == .offline && h.coordinator.otherDomainsUrgentDot == .none)
        other.apply(.stateChanged(.connected))
        var info = h.server.fixture.domain
        info.update.round = .init(
            id: "a", version: "3", state: .failed, hub: .failed, total: 1,
            done: 0, failed: 0, startedAt: Timestamp(rawValue: "2026-12-12T00:00:00Z"))
        other.replaceDomain(info, cursor: nil)
        #expect(other.domainMenuDot == .error && h.coordinator.otherDomainsUrgentDot == .error)
        other.replaceDomain(h.server.fixture.domain, cursor: nil)
        var task = try #require(h.server.fixture.tasks.first)
        task.unseenFailure = true
        other.replaceTasks([task], cursor: nil)
        #expect(other.domainMenuDot == .error)
        var session = h.row
        session.summary.pendingInteractions = 1
        other.replaceDevices(h.server.fixture.devices, cursor: nil)
        other.replaceSessions([session], cursor: nil)
        #expect(h.coordinator.otherDomainsUrgentDot == .waiting)
        other.apply(.stateChanged(.disconnected))
        #expect(other.domainMenuDot == .offline && h.coordinator.otherDomainsUrgentDot == .none)
    }
}
