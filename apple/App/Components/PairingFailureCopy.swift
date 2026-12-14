import CoveKit
import Foundation
import SwiftUI

/// How long to wait when the hub's `rate_limited` names no seconds.
enum PairingRateLimit {
    static let defaultSeconds = 30
}

/// What a pairing failure says on both pairing surfaces (`design/modules.md` §5): the pasted-link page and the
/// scanner. Version gates name their page's heading; the rate limit has its own line, which counts down in place.
enum PairingFailureCopy {
    /// The red line for a failure. A rate-limited failure gets `rateLimited(seconds:)`, which ticks down.
    static func line(for failure: AppCoordinator.PairingFailure) -> String {
        switch failure {
        case .invalidLink:
            return String(localized: "Invalid pairing link")
        case .newerLink, .clientOutdated:
            return String(localized: "App update required")
        case .unreachable:
            return String(localized: "Unable to reach the hub")
        case .notThisDomain:
            return String(localized: "Not this domain")
        case .setupIncomplete:
            return String(localized: "Hub setup is not finished")
        case .codeInvalid:
            return String(localized: "Pairing code is no longer valid")
        case .rateLimited(let retryAfterS):
            return rateLimited(seconds: max(1, retryAfterS ?? PairingRateLimit.defaultSeconds))
        case .hubOutdated:
            return String(localized: "Hub update required")
        case .credentialStorage:
            return String(localized: "Cove could not save the credentials in Keychain")
        }
    }

    /// How long to wait, in seconds or whole minutes.
    static func rateLimited(seconds: Int) -> String {
        if seconds >= 60 {
            let minutes = max(1, Int((Double(seconds) / 60.0).rounded(.up)))
            return String(localized: "Too many attempts. Try again in \(minutes) minutes")
        }
        return String(localized: "Too many attempts. Try again in \(seconds) seconds")
    }
}

/// The one place a rate-limit countdown ticks, for the pasted-link page and the scanner: one second off, then
/// `onTick` updates the line (the last tick says zero, so the caller can clear it).
struct PairingRateLimitCountdown: ViewModifier {
    @Binding var remaining: Int
    let onTick: (Int) -> Void

    func body(content: Content) -> some View {
        content.task(id: remaining) {
            guard remaining > 0 else { return }
            try? await Task.sleep(for: .seconds(1))
            guard !Task.isCancelled else { return }
            remaining -= 1
            onTick(remaining)
        }
    }
}

extension View {
    func pairingRateLimitCountdown(remaining: Binding<Int>, onTick: @escaping (Int) -> Void) -> some View {
        modifier(PairingRateLimitCountdown(remaining: remaining, onTick: onTick))
    }
}
