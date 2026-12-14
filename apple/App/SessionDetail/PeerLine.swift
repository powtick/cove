import CoveKit
import SwiftUI

/// Mark the source before localization so a matching word in the decision or time stays plain.
struct PeerLine: View {
    let text: AttributedString
    let sessionID: String?
    let onOpenSession: (String) -> Void

    nonisolated static func title(_ title: String, id: String) -> AttributedString {
        var name = AttributedString(title.isEmpty ? id : title)
        name.link = URL(string: "cove-session:peer")
        return name
    }

    var body: some View {
        Text(text)
            .tint(CoveTheme.Colors.text2)
            .environment(
                \.openURL,
                OpenURLAction { _ in
                    if let sessionID { onOpenSession(sessionID) }
                    return .handled
                })
    }
}

extension SessionPeer {
    var linkedTitle: AttributedString { PeerLine.title(title, id: id) }
}
