import AgentBridgeKit
import Foundation

public struct DeliveredEvent: Identifiable, Hashable, Sendable {
    public let id: String
    public let plugin: String
    public let name: String
    public let icon: String?
    public let title: String
    public let actor: String?
    public let source: String?
    public let at: String
    public let test: Bool

    init?(_ card: JSONValue) {
        guard let id = card["id"]?.stringValue, let plugin = card["plugin"]?.stringValue,
            let name = card["name"]?.stringValue, let title = card["title"]?.stringValue,
            let at = card["at"]?.stringValue
        else { return nil }
        self.id = id
        self.plugin = plugin
        self.name = name
        self.title = title
        self.at = at
        icon = card["icon"]?.stringValue
        actor = card["actor"]?.stringValue
        source = card["source"]?.stringValue
        test = card["test"]?.boolValue == true
    }
}

/// The receipt comes from the hub. Never infer an attachment from text in the transcript.
struct EventDelivery {
    let text: String
    let events: [DeliveredEvent]

    init?(_ ext: Ext?) {
        guard let receipt = ext?["_cove"]?["delivery"], let caption = receipt["text"]?.stringValue,
            let cards = receipt["cards"]?.arrayValue
        else { return nil }
        text = caption
        events = cards.compactMap(DeliveredEvent.init)
    }

    var preview: String { ([text] + events.map(\.title)).filter { !$0.isEmpty }.joined(separator: " · ") }
}
