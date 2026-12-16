import Foundation
import Observation

/// How this iOS build was distributed, read from `Info.plist`'s `CoveDistribution` (`plan` §5).
///
/// Source and simulator builds leave the key empty so no update action appears.
/// `appstore` is reserved for a future App Store distribution and is inactive for now.
public enum AppDistribution: String, Hashable, Sendable {
    case testflight
    case appstore

    public static let infoPlistKey = "CoveDistribution"

    public init?(infoValue: String?) {
        guard let raw = infoValue?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
            !raw.isEmpty,
            let parsed = Self(rawValue: raw)
        else {
            return nil
        }
        self = parsed
    }

    public static func current(in bundle: Bundle = .main) -> AppDistribution? {
        AppDistribution(infoValue: bundle.object(forInfoDictionaryKey: infoPlistKey) as? String)
    }

    public var supportsInAppUpdate: Bool {
        self == .testflight
    }
}

/// Single source of truth for TestFlight URLs opened by the iOS app.
public enum AppUpdateURL {
    public static let testFlight = URL(string: "itms-beta://")
    public static let testFlightAppStore = URL(string: "https://apps.apple.com/app/testflight/id899247664")
}

/// Update facts observed from one domain's hub (`/auth/info` and connection state).
public struct AppUpdateSource: Hashable, Sendable {
    public let latestIOSVersion: String?
    public let outdated: Bool

    public init(latestIOSVersion: String?, outdated: Bool) {
        self.latestIOSVersion = latestIOSVersion
        self.outdated = outdated
    }
}

/// Derived update state across all joined domains for the current iOS build.
public enum AppUpdateState: Hashable, Sendable {
    case none
    case available(version: String)
    case required

    /// Whether Settings → About shows “Update in TestFlight”, About shows an amber dot,
    /// and “App update required” notices offer “Update App”.
    public var showsAboutAction: Bool {
        self != .none
    }

    /// Whether the home screen Settings avatar capsule shows an amber dot (only when required).
    public var showsSettingsDot: Bool {
        self == .required
    }
}

/// Observable client-wide iOS update state derived from installed version, distribution mark,
/// and each joined domain's `latest_client.ios` and outdated flags.
@MainActor
@Observable
public final class AppUpdate {
    public let installedVersion: String
    public let distribution: AppDistribution?
    public private(set) var sources: [String: AppUpdateSource] = [:]
    public private(set) var state: AppUpdateState = .none

    public var canOpenTestFlight: Bool {
        distribution?.supportsInAppUpdate == true
    }

    public init(installedVersion: String, distribution: AppDistribution?) {
        self.installedVersion = installedVersion
        self.distribution = distribution
    }

    /// Pure evaluator: returns `.none` unless `distribution == .testflight`, `.required` if any
    /// domain marks the client outdated, else `.available(version:)` with the highest version
    /// strictly newer than `installedVersion`.
    public nonisolated static func evaluate(
        installedVersion: String,
        distribution: AppDistribution?,
        sources: some Sequence<AppUpdateSource>
    ) -> AppUpdateState {
        guard distribution?.supportsInAppUpdate == true else { return .none }
        var hasRequired = false
        var highestNewer: String?
        for source in sources {
            if source.outdated {
                hasRequired = true
            }
            guard let candidate = source.latestIOSVersion?.trimmingCharacters(in: .whitespacesAndNewlines),
                !candidate.isEmpty,
                HubAuthClient.compareSemver(installedVersion, candidate) < 0
            else {
                continue
            }
            if let existing = highestNewer {
                if HubAuthClient.compareSemver(existing, candidate) < 0 {
                    highestNewer = candidate
                }
            } else {
                highestNewer = candidate
            }
        }
        if hasRequired { return .required }
        if let highestNewer { return .available(version: highestNewer) }
        return .none
    }

    public func observe(domainID: String, latestIOSVersion: String?, outdated: Bool) {
        sources[domainID] = AppUpdateSource(latestIOSVersion: latestIOSVersion, outdated: outdated)
        recompute()
    }

    public func setOutdated(_ outdated: Bool, for domainID: String) {
        let current = sources[domainID]
        if current == nil && !outdated { return }
        sources[domainID] = AppUpdateSource(latestIOSVersion: current?.latestIOSVersion, outdated: outdated)
        recompute()
    }

    public func remove(domainID: String) {
        guard sources.removeValue(forKey: domainID) != nil else { return }
        recompute()
    }

    private func recompute() {
        state = Self.evaluate(
            installedVersion: installedVersion,
            distribution: distribution,
            sources: sources.values
        )
    }
}
