#if DEBUG
    import Foundation
    import CoveKit

    extension DebugFixture {
        static var eventDemo: Bool { ProcessInfo.processInfo.arguments.contains("-cove-ui-events") }

        static var accountsDemo: Bool { ProcessInfo.processInfo.arguments.contains("-cove-ui-accounts") }
        static var chinese: Bool { accountsDemo && Locale.preferredLanguages.first?.hasPrefix("zh") == true }

        struct Sample: Decodable {
            struct Mail: Decodable {
                let name: String
                let names: [String]
                let description: String
                let fields: [String]
                let tools: [[String]]
            }
            let mail: Mail
        }

        static var mailbox: Sample.Mail? {
            guard let url = Bundle.main.url(forResource: chinese ? "plugins" : "plugins.en", withExtension: "json"),
                let data = try? Data(contentsOf: url)
            else { return nil }
            return try? JSONDecoder().decode(Sample.self, from: data).mail
        }

        static func populate(_ plugin: inout Plugin) {
            guard let mail = mailbox else { return }
            plugin.name = mail.name
            plugin.description = mail.description
            plugin.hasSettings = true
            plugin.hasLogin = true
            let one = ProcessInfo.processInfo.arguments.contains("-cove-ui-one")
            plugin.accounts = mail.names.prefix(one ? 1 : 3).enumerated().map { index, name in
                .init(id: name, name: name, slot: name, state: index == 1 ? .loginExpired : .running, version: 1)
            }
            let failed = ProcessInfo.processInfo.arguments.contains("-cove-ui-failed")
            if failed || ProcessInfo.processInfo.arguments.contains("-cove-ui-empty") {
                plugin.accounts = []
                plugin.state = failed ? .failed : .needsLogin
                plugin.problem = failed ? "Connection refused" : nil
            }
            plugin.account = plugin.accounts?.first.map { .init(id: $0.id, name: $0.name) }
            plugin.tools = mail.tools.map { .init(name: $0[0], title: $0[1]) }
        }

        @MainActor static func eventFixture(_ plugin: Plugin, sessions: [String]) -> EventFixture? {
            guard
                let url = Bundle.main.url(
                    forResource: chinese ? "plugin-events" : "plugin-events.en", withExtension: "json"),
                let sample = try? Data(contentsOf: url)
            else { return nil }
            let fixture = EventFixture(sample: sample, plugin: plugin, sessions: sessions)
            if accountsDemo, let mail = mailbox {
                fixture?.configure(fields: mail.fields)
            }
            return fixture
        }
    }
#endif
