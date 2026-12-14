import AgentBridgeKit
import Foundation
import Testing

@testable import CoveKit

@Suite(.timeLimit(.minutes(1)))
@MainActor
struct LiveProfileTests {
    @Test func onlyReadsOnInitialLoadReturnAndDomainChanges() async throws {
        let h = try await MenuHarness.connected()
        let runtime = try #require(h.coordinator.runtimes[h.domain.id])
        await runtime.profileRead?.value
        let profile = h.domain.account
        #expect(profile.name == "Mira" && profile.info?.avatarMaxBytes == 4096)
        let other = DomainModel(
            record: .init(
                id: "B", name: "B", addresses: [],
                fingerprint: h.domain.record.fingerprint), now: { Date(timeIntervalSince1970: 0) })
        h.coordinator.appStore.upsert(other)
        await h.coordinator.selectDomain(other.id)
        #expect(h.coordinator.appStore.currentDomain?.account.name == "")
        let get = CoveOps.profileGet.name
        try await h.server.reply(get, with: ProfileGetResult(profile: .init(name: "Second"), avatarMaxBytes: 98))
        await h.coordinator.selectDomain(h.domain.id)
        await runtime.profileRead?.value
        #expect(profile.name == "Second")
        try await h.server.reply(get, with: ProfileGetResult(profile: .init(name: "Third"), avatarMaxBytes: 1234))
        await runtime.handle(
            .topicChanged(.domain(.init(cursor: Cursor(epoch: 1, seq: 2), value: h.server.fixture.domain))))
        await runtime.profileRead?.value
        #expect(profile.name == "Third" && profile.info?.avatarMaxBytes == 1234)
        #expect(await h.server.calls[get]?.count == 3)
        #expect(other.account.info == nil)
        await h.coordinator.selectDomain(other.id)
        try await h.server.reply(
            get, with: ProfileGetResult(profile: .init(name: "After leaving"), avatarMaxBytes: 1234))
        await h.coordinator.leaveDomain(domainID: other.id)
        await runtime.profileRead?.value
        #expect(h.coordinator.appStore.currentDomain?.account.name == "After leaving")
    }

    #if canImport(SQLite3) && canImport(CoreGraphics) && canImport(ImageIO) && canImport(UniformTypeIdentifiers)
        @Test func cachedPhotoIsRestoredOnlyForItsDomainAndClearedOnLeave() async throws {
            let fixture = try MockHubFixture.loadDefault()
            let server = CoordinatorMockServer(fixture: fixture)
            let cache = try SQLiteDomainCacheStore(fileURL: nil)
            let app = AppCoordinator(
                credentialStore: InMemoryCredentialStore(), cache: cache,
                configStore: .inMemory(), wsTransport: CoordinatorMockTransport(server: server),
                httpTransport: MockUploadHTTPTransport())
            let record = try fixture.makeDomainRecord()
            try await app.attachFixtureDomain(record, token: "test")
            let runtime = try #require(app.runtimes[record.id])
            while runtime.profileRead == nil {
                try Task.checkCancellation()
                await Task.yield()
            }
            await runtime.profileRead?.value
            let input = try FileTransferAndUtilitiesTests().makeSyntheticPNG(width: 60, height: 80)
            try await server.reply(
                CoveOps.profileUpdate.name,
                with: ProfileUpdateResult(
                    profile: .init(name: "Mira", avatar: "file-ref-001")))
            await app.savePhoto(input, domainID: record.id)
            let offline = DomainModel(record: record, now: { Date(timeIntervalSince1970: 0) })
            offline.hydrate(from: try await cache.loadPartition(hubID: record.id))
            #expect(offline.account.name == "Mira")
            #expect(offline.account.photo != nil && offline.account.photo == runtime.model.account.photo)
            #expect(try await cache.loadPartition(hubID: "other").topicValues.isEmpty)
            await app.leaveDomain(domainID: record.id)
            #expect(try await cache.loadPartition(hubID: record.id).topicValues.isEmpty)
            #expect(runtime.model.account.photo == nil)
        }
    #endif

    @Test func trimmedNameWritesOnlyOnceAndDoesNotOverwritePhoto() async throws {
        let h = try await MenuHarness.connected()
        let id = h.domain.id
        await h.coordinator.runtimes[id]?.profileRead?.value
        let method = CoveOps.profileUpdate.name
        try await h.server.reply(method, with: ProfileUpdateResult(profile: .init(name: "K", avatar: "stale")))
        for input in ["  ", " Mira ", "  K\n", "K"] { await h.coordinator.saveName(input, domainID: id) }
        #expect(h.domain.account.name == "K")
        #expect(!h.domain.account.hasPhoto)
        let calls = await h.server.calls[method] ?? []
        #expect(calls.count == 1)
        #expect(calls.first == .object(["field": .string("name"), "name": .string("K")]))
        await h.server.reject(method, name: "invalid_params")
        await h.coordinator.saveName("Not allowed", domainID: id)
        #expect(h.domain.account.name == "K" && h.domain.account.nameFailure != nil)
    }

    #if canImport(CoreGraphics) && canImport(ImageIO) && canImport(UniformTypeIdentifiers)
        @Test func cropsAndUploadsWithinLimitThenReadsWithDomainCredentialAndRemoves() async throws {
            let http = MockUploadHTTPTransport()
            let h = try await MenuHarness.connected(httpTransport: http)
            let id = h.domain.id
            let runtime = try #require(h.coordinator.runtimes[id])
            await runtime.profileRead?.value
            let input = try FileTransferAndUtilitiesTests().makeSyntheticPNG(width: 600, height: 300)
            let image = try await ProfileRules.avatar(input, maxBytes: 4096, longEdge: 600)
            #expect(image.width == 300 && image.height == 300 && image.data.count <= 4096)
            let smaller = try await ProfileRules.avatar(input, maxBytes: image.data.count - 1, longEdge: 600)
            #expect(smaller.width == smaller.height && smaller.width < image.width)
            let method = CoveOps.profileUpdate.name
            let response = CoveProfile(name: "stale", avatar: "file-ref-001")
            try await h.server.reply(method, with: ProfileUpdateResult(profile: response))
            await h.coordinator.savePhoto(input, domainID: id)
            let account = h.domain.account
            #expect(account.name == "Mira" && account.photo == image.data)
            #expect(account.preview == nil && account.photoFailure == nil)
            #expect(await http.recorded.map(\.method) == ["POST", "PATCH"])
            let calls = await h.server.calls[method] ?? []
            #expect(calls == [.object(["field": .string("avatar"), "avatar": .string("file-ref-001")])])
            await h.server.reject(method, name: "invalid_params")
            await h.coordinator.savePhoto(nil, domainID: id)
            #expect(account.photo == image.data && account.photoFailure != nil)
            try await h.server.reply(method, with: ProfileUpdateResult(profile: .init(name: "Mira")))
            await h.coordinator.savePhoto(nil, domainID: id)
            #expect(await h.server.calls[method]?.last == .object(["field": .string("avatar")]))
            #expect(!account.hasPhoto && account.photo == nil && account.photoFailure == nil)
            let get = CoveOps.profileGet.name
            try await h.server.reply(get, with: ProfileGetResult(profile: response, avatarMaxBytes: 1))
            h.coordinator.reloadProfile(domainID: id)
            await runtime.profileRead?.value
            #expect(await http.recorded.last?.path == "/files/file-ref-001")
            #expect(account.photo == image.data)
            await h.coordinator.savePhoto(input, domainID: id)
            #expect(account.photo == image.data && account.photoFailure != nil && account.preview == nil)
            #expect(await http.recorded.count == 3 && h.domain.account.info?.avatarMaxBytes == 1)
            #expect(await h.server.calls[method]?.count == 3)
        }
    #endif
}
