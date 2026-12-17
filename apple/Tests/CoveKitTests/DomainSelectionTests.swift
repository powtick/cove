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

    @Test func bothSavedHubsKeepTheirConnectionsWhileOnlyTheTargetedOneReceivesEdits() async throws {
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
        #expect(app.appStore.domains.filter(\.isReachable).map(\.id) == [home.id, work.id])
        let method = CoveOps.domainRename.name
        var renamed = fixture.domain
        renamed.name = "Home Lab"
        try await hubs.home.reply(method, with: DomainRenameResult(domain: renamed))
        try await app.renameDomain(domainID: home.id, to: "Home Lab")
        #expect(await hubs.home.calls[method]?.count == 1)
        #expect(await hubs.work.calls[method] == nil)
        #expect(await hubs.work.calls[CoveOps.hello.name]?.count == 1)
        #expect(await hubs.home.calls[CoveOps.hello.name]?.count == 1)
        #expect(app.appStore.domain(id: work.id)?.domainInfo?.name == "Work")
        await app.leaveDomain(domainID: work.id)
        #expect(app.appStore.domains.filter(\.isReachable).map(\.id) == [home.id])
        #expect(app.appStore.domain(id: home.id)?.domainInfo?.name == "Home Lab")
        await app.leaveDomain(domainID: home.id)
    }

    @Test func selectionMovesTheLastSessionAndDraftButTheListKeepsEveryDomain() async throws {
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
        #expect(Set(app.mergedSessionTree().repositories.map(\.domainID)) == [h.domain.id, other.id])
        app.activeSessionID = h.detail.scopedID
        let draft = h.coordinator.newSession
        draft.open(from: .home)
        draft.draftText = "Still writing"
        draft.attachments = [h.photo]
        await h.coordinator.selectDomain(other.id)
        #expect(app.activeSessionID == nil && app.lastViewedSessionID == nil)
        #expect(draft.target?.domainID == other.id && draft.draftText == "Still writing")
        #expect(draft.attachments.isEmpty)
        #expect(Set(app.mergedSessionTree().repositories.map(\.domainID)) == [h.domain.id, other.id])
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
        #expect(app.selectedDomainID == nil && app.domains.isEmpty)
    }
}
