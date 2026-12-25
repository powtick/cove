import Foundation
import Testing

@testable import CoveKit

@MainActor
struct NotificationSettingsTests {
    @Test func missingDurationsUseOpsDefaultsAndEachHelloReplacesPriorValues() throws {
        let fixture = try MockHubFixture.loadDefault()
        let domain = DomainModel(record: try fixture.makeDomainRecord(), now: { .distantPast })
        var hello = fixture.hello
        hello.constants.notifyHeartbeatMs = 100
        hello.constants.presenceReportIntervalMs = nil
        hello.constants.pushEscalateMs = 300
        domain.apply(.connected(hello))
        #expect(domain.constants.notifyHeartbeatMs == 100)
        #expect(domain.constants.presenceReportIntervalMs == SharedConstants.defaults.presenceReportIntervalMs)
        #expect(domain.constants.pushEscalateMs == 300)
        hello.constants.notifyHeartbeatMs = nil
        hello.constants.presenceReportIntervalMs = 200
        hello.constants.pushEscalateMs = nil
        domain.apply(.connected(hello))
        #expect(domain.constants.notifyHeartbeatMs == SharedConstants.defaults.notifyHeartbeatMs)
        #expect(domain.constants.presenceReportIntervalMs == 200)
        #expect(domain.constants.pushEscalateMs == SharedConstants.defaults.pushEscalateMs)
    }

    @Test func settingsListFollowsEachHubsModuleAdvertisement() throws {
        let fixture = try MockHubFixture.loadDefault()
        let record = try fixture.makeDomainRecord()
        let first = DomainModel(record: record, now: { .distantPast })
        let second = DomainModel(
            record: .init(id: "other", name: "Other", addresses: record.addresses, fingerprint: record.fingerprint),
            now: { .distantPast })
        let store = AppStore(domains: [first, second])
        var hello = fixture.hello
        hello.modules = [.automations]
        first.apply(.connected(hello))
        second.apply(.connected(hello))
        #expect(store.notificationDomains.isEmpty)
        hello.modules = [.push]
        second.apply(.connected(hello))
        #expect(store.notificationDomains.map(\.id) == [second.id])
        first.apply(.connected(hello))
        #expect(store.notificationDomains.map(\.id) == [first.id, second.id])
    }
}
