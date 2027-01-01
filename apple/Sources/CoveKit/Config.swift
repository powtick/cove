import Foundation

/// Theme appearance preference stored locally on this device.
public enum AppearancePreference: String, Hashable, Sendable, Codable {
    case system
    case light
    case dark
}

/// Language preference stored locally on this device.
public enum LanguagePreference: String, Hashable, Sendable, Codable {
    case system
    case en
    case zhHans = "zh-Hans"
}

/// Snapshot of all non-synced local client preferences (`docs/architecture/boundary.md`).
public struct LocalPreferences: Hashable, Sendable, Codable {
    public var appearance: AppearancePreference
    public var language: LanguagePreference
    /// Last domain shown on the home screen. Use the first paired domain when the selection is missing.
    public var selectedDomainID: String?
    /// The domain filter's choice (`design/modules.md` §1 “Domain filter”); nil shows every domain.
    public var domainFilter: String?
    /// The agent the last session made on this device started with (the new-session page's default agent).
    public var lastAgent: String?
    /// Keyed by the raw agent id, shared across all launch devices on this client.
    var lastModels: [String: ModelSelection]?
    static let newSessionDraftKey = "new"

    mutating func recordModel(_ item: ModelSelection, for agent: String) {
        if lastModels == nil { lastModels = [:] }
        lastModels?[agent] = item
    }

    /// Draft text keyed by `"\(domainID)::\(sessionID)"` (or `newSessionDraftKey` for the new-session composer).
    public var drafts: [String: String]

    public init(
        appearance: AppearancePreference = .system,
        language: LanguagePreference = .system,
        selectedDomainID: String? = nil,
        domainFilter: String? = nil,
        lastAgent: String? = nil,
        drafts: [String: String] = [:]
    ) {
        self.appearance = appearance
        self.language = language
        self.selectedDomainID = selectedDomainID
        self.domainFilter = domainFilter
        self.lastAgent = lastAgent
        self.drafts = drafts
    }
}

/// Optional development-only connection override read from launch environment variables
/// (`COVE_DEV_CONNECT_LINK`, `COVE_DEV_TOKEN`) for connecting directly to `tools/mock-hub`.
public struct DevBootstrapConfig: Hashable, Sendable {
    public let connectLink: String
    public let bearerToken: String
    public let domainName: String

    public init(connectLink: String, bearerToken: String, domainName: String = "Studio") {
        self.connectLink = connectLink
        self.bearerToken = bearerToken
        self.domainName = domainName
    }

    /// Reads optional mock-hub bootstrap environment variables (code rule C8: only read in `Config.swift`).
    public static func fromEnvironment() -> DevBootstrapConfig? {
        let env = ProcessInfo.processInfo.environment
        guard let link = env["COVE_DEV_CONNECT_LINK"], !link.isEmpty,
            let token = env["COVE_DEV_TOKEN"], !token.isEmpty
        else {
            return nil
        }
        let name = env["COVE_DEV_DOMAIN_NAME"].flatMap { $0.isEmpty ? nil : $0 } ?? "Studio"
        return DevBootstrapConfig(connectLink: link, bearerToken: token, domainName: name)
    }
}

/// The single module permitted to read and write `UserDefaults` (code rule C8).
public actor LocalConfigStore {
    private static let preferencesKey = "dev.powtick.cove.localPreferences.v1"

    private enum Storage {
        case userDefaults(suiteName: String?)
        case memory(LocalPreferences)
    }

    private var storage: Storage
    private var memoryNavigation = NavigationLayout()

    public init(suiteName: String? = nil) {
        self.storage = .userDefaults(suiteName: suiteName)
    }

    private init(memory initial: LocalPreferences) {
        self.storage = .memory(initial)
    }

    /// Creates an isolated in-memory preference store (used in tests without touching `~/Library/Preferences`).
    public static func inMemory(_ initial: LocalPreferences = LocalPreferences()) -> LocalConfigStore {
        LocalConfigStore(memory: initial)
    }

    public func load() -> LocalPreferences {
        switch storage {
        case .memory(let prefs):
            return prefs
        case .userDefaults(let suiteName):
            let defaults = userDefaults(suiteName: suiteName)
            guard let data = defaults.data(forKey: Self.preferencesKey),
                let decoded = try? JSONDecoder().decode(LocalPreferences.self, from: data)
            else {
                return LocalPreferences()
            }
            return decoded
        }
    }

    public func save(_ preferences: LocalPreferences) {
        switch storage {
        case .memory:
            storage = .memory(preferences)
        case .userDefaults(let suiteName):
            let defaults = userDefaults(suiteName: suiteName)
            guard let data = try? JSONEncoder().encode(preferences) else { return }
            defaults.set(data, forKey: Self.preferencesKey)
        }
    }

    public func update(_ transform: @Sendable (inout LocalPreferences) -> Void) -> LocalPreferences {
        var current = load()
        transform(&current)
        save(current)
        return current
    }

    /// The topic and session lists’ order and pins on this device, under their own key so a damaged one loses only itself.
    public func loadNavigation() -> NavigationLayout {
        switch storage {
        case .memory: memoryNavigation
        case .userDefaults(let suiteName):
            NavigationLayout.parse(userDefaults(suiteName: suiteName).data(forKey: NavigationLayout.storeKey))
        }
    }

    public func saveNavigation(_ layout: NavigationLayout) {
        switch storage {
        case .memory: memoryNavigation = layout
        case .userDefaults(let suiteName):
            guard let data = layout.data else { return }
            userDefaults(suiteName: suiteName).set(data, forKey: NavigationLayout.storeKey)
        }
    }

    public func clearDrafts(domainID: String) {
        let prefix = "\(domainID)::"
        _ = update { prefs in
            prefs.drafts = prefs.drafts.filter { !$0.key.hasPrefix(prefix) }
            if prefs.selectedDomainID == domainID {
                prefs.selectedDomainID = nil
            }
            // The filtered domain is gone: every domain shows, also if it is joined again.
            if prefs.domainFilter == domainID { prefs.domainFilter = nil }
        }
    }

    public func resetAll() {
        switch storage {
        case .memory:
            storage = .memory(LocalPreferences())
            memoryNavigation = NavigationLayout()
        case .userDefaults(let suiteName):
            let defaults = userDefaults(suiteName: suiteName)
            defaults.removeObject(forKey: Self.preferencesKey)
            defaults.removeObject(forKey: NavigationLayout.storeKey)
            if let suiteName {
                defaults.removePersistentDomain(forName: suiteName)
            }
        }
    }

    private func userDefaults(suiteName: String?) -> UserDefaults {
        if let suiteName, let suite = UserDefaults(suiteName: suiteName) {
            return suite
        }
        return UserDefaults.standard
    }
}
