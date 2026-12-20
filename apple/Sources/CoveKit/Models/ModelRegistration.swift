import Foundation

/// Brand spelling is independent of command IDs, capabilities and provider support.
public enum AgentDisplay {
    private static let brands = [
        "agy": NSLocalizedString("Antigravity", comment: "Agent name"),
        "shell": NSLocalizedString("Terminal", comment: "Agent name"),
    ]

    public static func name(for agent: String, reported: String? = nil) -> String {
        brands[agent] ?? reported ?? ProviderForms.names[agent] ?? agent
    }
}

public enum RegistrationFormat: String, Sendable {
    case env, toml

    public init?(agent: String) {
        guard let format = ProviderForms.formats[agent] else { return nil }
        self.init(rawValue: format)
    }
}

/// Only the form owns the pasted native config and key. Never include them in navigation state,
/// error strings, logs or cached records. The hub parses the native config on the single write.
public struct ProviderDraft: Sendable {
    public let original: Provider?
    public private(set) var agent: String
    public var name: String
    public var config: String
    public var key = ""

    public init(editing: Provider? = nil) {
        original = editing
        agent = editing?.agent ?? ProviderForms.agents.first ?? ""
        name = editing?.name ?? ""
        config = editing?.configText ?? ""
    }

    public var format: RegistrationFormat? { RegistrationFormat(agent: agent) }

    public mutating func selectAgent(_ id: String) {
        guard original == nil, agent != id, RegistrationFormat(agent: id) != nil else { return }
        agent = id
        config = ""
        key = ""
    }

    var trimmedName: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }
    var apiKey: String? { format == .toml && !key.isEmpty ? key : nil }

    public func nameTaken(in providers: [Provider]) -> Bool {
        let candidate = trimmedName
        return !candidate.isEmpty
            && providers.contains {
                $0.id != original?.id && $0.agent == agent && $0.name == candidate
            }
    }

    public func canSave(in providers: [Provider]) -> Bool {
        format != nil && !trimmedName.isEmpty && !name.contains("\0") && !nameTaken(in: providers)
            && !config.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }
}

public struct ModelDraft: Sendable {
    public let original: ProviderModel?
    public let provider: Provider
    public var name: String
    public var context: String
    public private(set) var efforts: [String]
    public var defaultEffort: String?
    public var imageInput: Bool
    public var other: String

    public init(provider: Provider, editing: ProviderModel? = nil) {
        self.provider = provider
        original = editing
        name = editing?.name ?? ""
        context = editing.map { String($0.contextWindow) } ?? ""
        efforts = editing?.efforts ?? []
        defaultEffort = editing?.defaultEffort
        imageInput = editing?.imageInput ?? false
        other = editing?.other ?? ""
    }

    public var format: RegistrationFormat? { RegistrationFormat(agent: provider.agent) }
    public var availableEfforts: [String] { ProviderForms.efforts[provider.agent] ?? [] }

    public mutating func toggleEffort(_ value: String) {
        guard availableEfforts.contains(value) else { return }
        efforts = availableEfforts.filter { ($0 == value) != efforts.contains($0) }
        if !efforts.contains(defaultEffort ?? "") { defaultEffort = efforts.first }
    }

    public var validName: Bool { RegistrationRules.validName(name) }

    public var contextWindow: Int? {
        let text = context.trimmingCharacters(in: .whitespacesAndNewlines)
        guard text.wholeMatch(of: /[1-9][0-9]*/) != nil, let value = Int(text),
            value <= RegistrationRules.contextWindowMax
        else { return nil }
        return value
    }

    public func nameTaken(in models: [ProviderModel]) -> Bool {
        let candidate = RegistrationRules.identity(name)
        return !name.isEmpty
            && models.contains {
                $0.id != original?.id && $0.provider == provider.id && RegistrationRules.identity($0.name) == candidate
            }
    }

    public func canSave(in models: [ProviderModel]) -> Bool {
        guard format != nil, validName, !nameTaken(in: models), contextWindow != nil,
            efforts.allSatisfy(availableEfforts.contains), Set(efforts).count == efforts.count
        else { return false }
        return defaultEffort.map(efforts.contains) ?? efforts.isEmpty
    }
}
