#if DEBUG
    import CoveKit
    import Foundation

    /// Offline sample data for `CoveUITests`, loaded only in Debug builds when launched with `-cove-ui-fixture`.
    @MainActor
    enum DebugFixture {
        static let launchFlag = "-cove-ui-fixture"

        private struct Fixture: Decodable {
            let sessions: [CoveSession]
            let devices: [Device]
            let workspaces: [CoveWorkspace]
        }

        static func makeCoordinator() -> AppCoordinator? {
            guard ProcessInfo.processInfo.arguments.contains(launchFlag),
                let url = Bundle.main.url(forResource: "default", withExtension: "json"),
                let data = try? Data(contentsOf: url),
                let fixture = try? JSONDecoder().decode(Fixture.self, from: data)
            else { return nil }

            let primaryDevice = fixture.devices.first?.id
            let domains = ["Workshop", "Lab"].enumerated().compactMap { index, name -> DomainModel? in
                guard let fingerprint = Fingerprint(digest: Data((0..<32).map { UInt8($0 + index) })) else {
                    return nil
                }
                let record = DomainRecord(id: name.lowercased(), name: name, addresses: [], fingerprint: fingerprint)
                let domain = DomainModel(record: record, now: { Date(timeIntervalSince1970: 0) })
                domain.apply(.stateChanged(.connected))
                domain.replaceDevices(fixture.devices, cursor: nil)
                domain.replaceWorkspaces(fixture.workspaces, cursor: nil)
                // Keep Workshop full and leave Lab's secondary devices with empty projects to test empty repo rows.
                let sessions =
                    index == 0
                    ? fixture.sessions
                    : fixture.sessions.filter { $0.device == primaryDevice && $0.archivedAt == nil }
                domain.replaceSessions(sessions, cursor: nil)
                return domain
            }
            guard !domains.isEmpty else { return nil }
            return AppCoordinator(
                appStore: AppStore(domains: domains),
                credentialStore: InMemoryCredentialStore(),
                configStore: .inMemory(),
                wsTransport: URLSessionWebSocketTransport()
            )
        }
    }
#endif
