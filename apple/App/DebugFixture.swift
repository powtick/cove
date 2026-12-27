#if DEBUG
    import CoveKit
    import Foundation
    import SwiftUI

    /// Offline sample data for `CoveUITests`, loaded only in Debug builds when launched with `-cove-ui-fixture`.
    @MainActor
    enum DebugFixture {
        static let launchFlag = "-cove-ui-fixture"
        /// Each time the app comes to the front, as if a notification of Lab's automation had been tapped.
        static let notifiedFlag = "-cove-ui-notified"

        private struct Fixture: Decodable {
            let sessions: [CoveSession]
            let devices: [Device]
            let workspaces: [CoveWorkspace]
            let hello: HelloResult
            let tasks: [CoveTask]
            let plugins: [Plugin]
            let pluginLibraries: [PluginLibrary]

            private enum CodingKeys: String, CodingKey {
                case sessions, devices, workspaces, hello, tasks, plugins
                case pluginLibraries = "plugin_libraries"
            }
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
                var hello = fixture.hello
                hello.hub.name = name
                // Push would ask for permission.
                hello.modules = [.automations, .plugins]
                domain.apply(.connected(hello))
                domain.apply(.stateChanged(.connected))
                domain.replaceDevices(fixture.devices, cursor: nil)
                domain.replaceWorkspaces(fixture.workspaces, cursor: nil)
                // Keep Workshop full and leave Lab's secondary devices with empty projects to test empty repo rows.
                let sessions =
                    index == 0
                    ? fixture.sessions
                    : fixture.sessions.filter { $0.device == primaryDevice && $0.archivedAt == nil }
                domain.replaceSessions(sessions, cursor: nil)
                let tasks = fixture.tasks.map { task in
                    var task = task
                    // Lab's failed and nobody has looked.
                    task.unseenFailure = index == 1
                    return task
                }
                domain.replaceTasks(tasks, cursor: nil)
                // Lab's one is signed out.
                domain.plugins.replace(fixture.plugins.filter { ($0.state == .loginExpired) == (index == 1) })
                domain.plugins.replace(libraries: index == 0 ? fixture.pluginLibraries : [])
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

    struct DebugNotification: ViewModifier {
        let coordinator: AppCoordinator
        let open: (NotificationDestination) -> Void

        @Environment(\.scenePhase) private var scenePhase

        func body(content: Content) -> some View {
            content.task(id: scenePhase) {
                guard scenePhase == .active, ProcessInfo.processInfo.arguments.contains(DebugFixture.notifiedFlag),
                    let lab = coordinator.appStore.domains.last, let task = lab.automations.first
                else { return }
                open(.automation(ScopedTaskID(domainID: lab.id, taskID: task.id)))
            }
        }
    }
#endif
