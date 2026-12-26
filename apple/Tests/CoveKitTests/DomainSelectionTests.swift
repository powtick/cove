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

    /// Two joined domains with the same rows: the fixture's and a copy of it.
    private func twoDomains() async throws -> (h: MenuHarness, other: DomainModel) {
        let h = try await MenuHarness.connected()
        let other = DomainModel(
            record: DomainRecord(
                id: "second", name: "Laboratory", addresses: [], fingerprint: h.domain.record.fingerprint),
            now: { Date(timeIntervalSince1970: 10) })
        other.replaceDevices(h.server.fixture.devices, cursor: nil)
        other.replaceWorkspaces(h.server.fixture.workspaces, cursor: nil)
        other.replaceSessions(h.server.fixture.sessions, cursor: nil)
        h.coordinator.appStore.upsert(other)
        return (h, other)
    }

    @Test func theDomainFilterNarrowsEveryListAndSendsNewSessionThere() async throws {
        let (h, other) = try await twoDomains()
        let app = h.coordinator.appStore
        #expect(app.scopeID == nil && app.shownDomains.map(\.id) == [h.domain.id, other.id])
        app.activeSessionID = h.detail.scopedID
        h.coordinator.setDomainFilter(other.id)
        #expect(app.scopeID == other.id && app.shownDomains.map(\.id) == [other.id])
        #expect(Set(app.mergedSessionTree().repositories.map(\.domainID)) == [other.id])
        #expect(app.navigationSources.map(\.id) == [other.id])
        // The session on screen and the domain it works in stay; New Session goes to the filtered domain.
        #expect(app.selectedDomainID == h.domain.id && app.activeSessionID == h.detail.scopedID)
        let draft = h.coordinator.newSession
        draft.open(from: .home)
        #expect(draft.target?.domainID == other.id)
        draft.draftText = "Still writing"
        h.coordinator.setDomainFilter(nil)
        #expect(draft.target?.domainID == other.id && draft.draftText == "Still writing")
        #expect(app.shownDomains.count == 2)
    }

    @Test func theDomainFilterIsKeptAndEndsWithItsDomain() async throws {
        let (h, other) = try await twoDomains()
        let app = h.coordinator.appStore
        h.coordinator.setDomainFilter(other.id)
        while await h.coordinator.configStore.load().domainFilter != other.id { await Task.yield() }
        await h.coordinator.selectDomain(h.domain.id)
        #expect(app.scopeID == other.id, "opening another domain's session leaves the filter alone")
        await h.coordinator.leaveDomain(domainID: other.id)
        #expect(app.chosenScope == nil && app.shownDomains.map(\.id) == [h.domain.id])
        #expect(await h.coordinator.configStore.load().domainFilter == nil)
        h.coordinator.setDomainFilter(h.domain.id)
        #expect(app.scopeID == nil, "with one domain there is nothing to filter")
    }

    @Test func joiningADomainShowsEveryDomainAgain() async throws {
        let fixture = try MockHubFixture.loadDefault()
        let record = try fixture.makeDomainRecord()
        let coordinator = AppCoordinator(
            credentialStore: InMemoryCredentialStore(), configStore: .inMemory(),
            wsTransport: CoordinatorMockTransport(server: CoordinatorMockServer(fixture: fixture)),
            httpTransport: PairingHTTPTransport(hello: fixture.hello, domainName: "Workshop", credential: "paired"))
        for id in ["first", "second"] {
            coordinator.appStore.upsert(
                DomainModel(
                    record: DomainRecord(id: id, name: id, addresses: [], fingerprint: record.fingerprint),
                    now: { Date(timeIntervalSince1970: 10) }))
        }
        coordinator.setDomainFilter("second")
        let link = ConnectTarget(
            hubID: record.id, addrs: record.addresses, fingerprint: record.fingerprint.base64, code: "cvt_one_time")
        #expect(try await coordinator.pairDomain(connectLink: ConnectLink.format(link)) == .joined(domainID: record.id))
        #expect(coordinator.appStore.scopeID == nil && coordinator.appStore.shownDomains.count == 3)
    }

    @Test func aSearchCountsWhatTheFilterHides() async throws {
        let (h, other) = try await twoDomains()
        let app = h.coordinator.appStore
        let title = try #require(h.server.fixture.sessions.first?.summary.title)
        #expect(app.hitsElsewhere(title).isEmpty, "nothing is hidden without a filter")
        h.coordinator.setDomainFilter(h.domain.id)
        let hits = app.hitsElsewhere(title)
        #expect(hits.map(\.domain.id) == [other.id])
        #expect(try #require(hits.first).count >= 1)
        #expect(app.hitsElsewhere("no such session anywhere").isEmpty)
        #expect(app.hitsElsewhere("").isEmpty, "without a search nothing is said about another domain")
    }

    #if canImport(CoreGraphics) && canImport(ImageIO)
        @Test func aDomainLogoIsUploadedOnceKeptAndTakenAway() async throws {
            let files = MockUploadHTTPTransport()
            let h = try await MenuHarness.connected(httpTransport: files)
            #expect(h.coordinator.takesLogo(domainID: h.domain.id))
            var older = h.server.fixture.hello
            older.constants.domainLogoMaxBytes = nil
            h.domain.apply(.connected(older))
            #expect(!h.coordinator.takesLogo(domainID: h.domain.id), "a hub from before logos offers no change")
            #expect(h.coordinator.domainLogo(h.domain) == nil)
            var domain = h.server.fixture.domain
            domain.logo = "file-ref-001"
            try await h.server.reply(CoveOps.domainSetLogo.name, with: DomainSetLogoResult(domain: domain))
            // One orange pixel.
            let picture = try #require(
                Data(
                    base64Encoded:
                        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mN4kaTzHwAFVwJcR9kWkgAAAABJRU5ErkJggg=="
                ))
            try await h.coordinator.setDomainLogo(domainID: h.domain.id, picture: picture)
            let logo = try #require(h.coordinator.domainLogo(h.domain))
            #expect(logo.ref == "file-ref-001" && h.domain.domainInfo?.logo == logo.ref)
            await h.coordinator.loadDomainLogo(domainID: h.domain.id)
            #expect(await files.recorded.map(\.method) == ["POST", "PATCH"], "the picture just sent is not downloaded")

            domain.logo = nil
            try await h.server.reply(CoveOps.domainSetLogo.name, with: DomainSetLogoResult(domain: domain))
            try await h.coordinator.setDomainLogo(domainID: h.domain.id, picture: nil)
            #expect(h.coordinator.domainLogo(h.domain) == nil && h.domain.domainInfo?.logo == nil)
            await #expect(throws: PhotoProcessorError.invalidImageData) {
                try await h.coordinator.setDomainLogo(domainID: h.domain.id, picture: Data("notes".utf8))
            }
            #expect(await h.server.calls[CoveOps.domainSetLogo.name]?.count == 2)
        }
    #endif

    @Test func aKeptLogoIsReplacedAndForgottenWithItsDomain() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("logos-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = DomainLogoStore(directory: folder)
        await store.save(DomainLogo(ref: "aa", data: Data([1])), domainID: "home")
        await store.save(DomainLogo(ref: "bb", data: Data([2])), domainID: "home")
        #expect(await store.load(domainID: "home", ref: "aa") == nil)
        #expect(await store.load(domainID: "home", ref: "bb") == Data([2]))
        #expect(await store.load(domainID: "home", ref: "../bb") == nil)
        await store.clear(domainID: "home")
        #expect(await store.load(domainID: "home", ref: "bb") == nil)
    }
}
