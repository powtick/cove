import CoveKit
import SwiftUI

@main
struct CoveApp: App {
    @UIApplicationDelegateAdaptor(PushNotifications.self) private var notifications
    @Environment(\.scenePhase) private var scenePhase
    private var coordinator: AppCoordinator { notifications.coordinator }

    var body: some Scene {
        WindowGroup {
            RootView(coordinator: coordinator, notifications: notifications)
                .preferredColorScheme(preferredScheme)
                .task {
                    await coordinator.start()
                }
                .task { await coordinator.presence.watch() }
                .onChange(of: coordinator.appStore.activeSessionID) { coordinator.presence.report() }
                .background { InputWatch { coordinator.presence.touch() } }
                .background { MenuTouch() }
                .onChange(of: scenePhase) { oldPhase, newPhase in
                    coordinator.setAppActive(newPhase == .active)
                    guard newPhase == .active, oldPhase != .active else { return }
                    Task { await coordinator.resumeOnForeground() }
                }
        }
    }

    private var preferredScheme: ColorScheme? {
        switch coordinator.preferences.appearance {
        case .system: nil
        case .light: .light
        case .dark: .dark
        }
    }
}
