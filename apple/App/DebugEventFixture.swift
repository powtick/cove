#if DEBUG
    import Foundation
    import CoveKit

    extension DebugFixture {
        static var eventDemo: Bool { ProcessInfo.processInfo.arguments.contains("-cove-ui-events") }
        @MainActor static func eventFixture(_ plugin: Plugin) -> EventFixture? {
            struct DataSet: Decodable {
                let type: PluginEventType
                let previous: String
                let folder: String
            }
            guard let url = Bundle.main.url(forResource: "plugin-events.en", withExtension: "json"),
                let data = try? Data(contentsOf: url),
                let fixture = try? JSONDecoder().decode(DataSet.self, from: data), let sample = fixture.type.sample
            else { return nil }
            let manifest = PluginManifest(
                schema: 1, id: "mail", name: "Mail", description: plugin.description, version: "0.3.0", server: [],
                events: [fixture.type])
            let info = PluginGetResult(plugin: plugin, manifest: manifest, settings: [:])
            var items: [PluginEvent] = []
            for i in 0..<13 {
                let at = Date(timeIntervalSinceNow: Double(-600 * i))
                let title = sample["title"]?.stringValue ?? "Mail"
                let folder = PluginAccount(id: i == 2 ? "projects" : "INBOX", name: i == 2 ? fixture.folder : "Inbox")
                let e = PluginEvent(
                    id: "event-\(i)", plugin: plugin.id, type: fixture.type.type, at: .init(at), receivedAt: .init(at),
                    source: folder, key: i < 2 ? "thread" : "thread-\(i)",
                    title: i == 0 ? title : i == 1 ? fixture.previous : "\(title) #\(13-i)",
                    body: i == 1 ? fixture.previous : sample["body"]?.stringValue, entry: i < 2 ? "event-mail" : nil,
                    version: 1, actor: .init(id: "customer", name: "Ari Chen"))
                items.append(e)
            }
            return EventFixture(info: info, events: items)
        }
    }
#endif
