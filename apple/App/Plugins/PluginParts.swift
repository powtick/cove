import CoveKit
import SwiftUI

/// A plugin's picture, or the module's mark while there is none.
struct PluginIconView: View {
    let coordinator: AppCoordinator
    let domain: DomainModel
    let icon: String?
    @ScaledMetric private var size: CGFloat

    @State private var picture: UIImage?

    /// It grows with the text, though less than the words beside it, which need the width.
    init(coordinator: AppCoordinator, domain: DomainModel, icon: String?, size: CGFloat) {
        self.coordinator = coordinator
        self.domain = domain
        self.icon = icon
        _size = ScaledMetric(wrappedValue: size, relativeTo: .largeTitle)
    }

    var body: some View {
        Group {
            if let picture {
                Image(uiImage: picture).resizable().scaledToFit()
            } else {
                Image(systemName: "puzzlepiece.extension").resizable().scaledToFit()
                    .foregroundStyle(CoveTheme.Colors.text2)
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
        // Read again once the domain is back, if it could not be read before.
        .task(id: Reading(icon: icon, reachable: domain.isReachable)) {
            guard let icon else {
                picture = nil
                return
            }
            if let png = await coordinator.pluginIcon(icon, in: domain) { picture = UIImage(data: png) }
        }
    }

    private struct Reading: Hashable {
        let icon: String?
        let reachable: Bool
    }
}

extension PluginTrouble {
    var sentence: String {
        switch self {
        case .loginExpired(silentDays: 0): String(localized: "Sign-in expired")
        case .loginExpired(silentDays: 1): String(localized: "Sign-in expired, no events for 1 day")
        case .loginExpired(let days): String(localized: "Sign-in expired, no events for \(days) days")
        case .failed: String(localized: "Stopped working")
        case .needsLogin: String(localized: "Not signed in")
        case .needsSettings: String(localized: "Required settings are missing")
        case .disabled: String(localized: "Turned off")
        case .problem(let words): words
        }
    }

    var color: Color { isError ? CoveTheme.Colors.err : CoveTheme.Colors.text2 }
}

extension PluginFailure {
    /// `fallback`: “Couldn't …”, for a reason without words of its own.
    func sentence(_ fallback: String) -> String {
        switch reason {
        case .hubUnreachable: String(localized: "Couldn't reach the hub")
        case .notRunning: String(localized: "The plugin isn't running")
        case .noAnswer: String(localized: "The plugin didn't respond")
        case .other: fallback
        }
    }
}
