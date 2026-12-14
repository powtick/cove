import CoveKit
import SwiftUI

@main
struct CoveApp: App {
    @UIApplicationDelegateAdaptor(PushNotifications.self) private var notifications
    private var coordinator: AppCoordinator { notifications.coordinator }

    var body: some Scene {
        WindowGroup {
            RootView(coordinator: coordinator, notifications: notifications)
                .preferredColorScheme(preferredScheme)
                .task {
                    await coordinator.start()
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
