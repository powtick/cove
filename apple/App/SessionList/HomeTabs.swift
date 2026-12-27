import CoveKit
import SwiftUI

/// The tabs of a narrow window (modules §1). Every tab keeps its own way back.
enum HomeTab: Hashable {
    case sessions, manage
}

/// The system tab bar.
struct HomeTabs<Sessions: View, Manage: View>: View {
    let coordinator: AppCoordinator
    @Binding var tab: HomeTab
    @ViewBuilder let sessions: Sessions
    @ViewBuilder let manage: Manage

    var body: some View {
        TabView(selection: $tab) {
            Tab("Sessions", systemImage: "bubble.left.and.bubble.right", value: HomeTab.sessions) {
                sessions.tint(nil)
            }
            Tab("Manage", systemImage: "square.grid.2x2", value: HomeTab.manage) {
                manage.tint(nil)
            }
            // design-lint: allow H9 the mark on the tab, not a sentence
            .badge(coordinator.manageNeedsAttention ? Text(verbatim: "!") : nil)
        }
        .tabBarMinimizeBehavior(.never)
        // The bar's own selection is neutral; the pages keep the system's tint.
        .tint(CoveTheme.Colors.text)
    }
}

extension AppCoordinator {
    /// The mark on “Manage”: a device error, an unseen failed run, a plugin that stopped, or an app too old for a hub.
    var manageNeedsAttention: Bool {
        hasDeviceModuleError || hasFailedScheduledTask || hasPluginProblem || appUpdate.state.showsSettingsDot
    }
}
