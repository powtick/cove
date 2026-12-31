#if DEBUG
    import Foundation
    import CoveKit

    extension DebugFixture {
        static var eventDemo: Bool { ProcessInfo.processInfo.arguments.contains("-cove-ui-events") }

        @MainActor static func eventFixture(_ plugin: Plugin, sessions: [String]) -> EventFixture? {
            guard let url = Bundle.main.url(forResource: "plugin-events.en", withExtension: "json"),
                let sample = try? Data(contentsOf: url)
            else { return nil }
            return EventFixture(sample: sample, plugin: plugin, sessions: sessions)
        }
    }
#endif
