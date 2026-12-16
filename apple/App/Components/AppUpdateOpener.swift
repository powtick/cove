import CoveKit
import UIKit

/// Opens TestFlight for a TestFlight build, falling back to the TestFlight App Store page
/// when TestFlight is not installed (`design/modules.md` §3, §5).
///
/// Calls `UIApplication.shared.open(_:options:)` directly because `SessionDetailView` overrides
/// SwiftUI's `openURL` environment to permit only web and mailto schemes.
@MainActor
enum AppUpdateOpener {
    static func openTestFlight() async {
        let app = UIApplication.shared
        if let betaURL = AppUpdateURL.testFlight, await app.open(betaURL, options: [:]) {
            return
        }
        if let storeURL = AppUpdateURL.testFlightAppStore {
            _ = await app.open(storeURL, options: [:])
        }
    }
}
