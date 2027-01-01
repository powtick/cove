import AgentBridgeKit
import Foundation

public struct ScopedPluginID: Hashable, Sendable {
    public let domainID: String
    public let pluginID: String

    public init(domainID: String, pluginID: String) {
        self.domainID = domainID
        self.pluginID = pluginID
    }
}

/// Why a plugin does not work, as its row and page say it (`design/modules.md` §6).
public enum PluginTrouble: Hashable, Sendable {
    /// `silentDays`: for how many whole days no event came; zero is not said.
    case loginExpired(silentDays: Int)
    case failed
    case needsLogin
    case needsSettings
    case disabled
    /// The plugin's own words, while it runs.
    case problem(String)

    public enum Remedy: Sendable { case signIn, settings, restart, turnOn }

    /// What a person can do about it.
    public var remedy: Remedy? {
        switch self {
        case .loginExpired, .needsLogin: .signIn
        case .needsSettings: .settings
        case .failed: .restart
        case .disabled: .turnOn
        case .problem: nil
        }
    }

    /// Something broke; the others were left unfinished or turned off by a person.
    public var isError: Bool {
        switch self {
        case .loginExpired, .failed, .problem: true
        case .needsLogin, .needsSettings, .disabled: false
        }
    }
}

extension Plugin {
    /// With accounts, status belongs to each row. A plugin that failed before sign-in still needs a restart.
    public func installationTrouble(now: Date) -> PluginTrouble? {
        guard let accounts else { return trouble(now: now) }
        guard accounts.isEmpty else { return nil }
        return state == .failed ? .failed : .needsLogin
    }

    /// Nil while it works or is on its way up.
    public func trouble(now: Date) -> PluginTrouble? {
        switch state {
        case .loginExpired:
            let last = lastEventAt.flatMap { TimeFormatter.parseISO8601($0.rawValue) }
            return .loginExpired(silentDays: last.map { max(0, Int(now.timeIntervalSince($0) / 86_400)) } ?? 0)
        case .failed: return .failed
        case .needsLogin: return .needsLogin
        case .needsSettings: return .needsSettings
        case .disabled: return .disabled
        default: return problem.map(PluginTrouble.problem)
        }
    }
}

extension DomainPlugins {
    /// The MCP server agents get the plugins' tools from; a tool there is `<key>__<tool>`.
    private static let toolServer = "cove"

    /// “Lark · Send a message” for a call of a plugin's tool; nil for any other tool, and once the plugin is gone.
    public func toolName(for call: MCPToolReference) -> String? {
        match(call)?.title
    }

    func match(_ call: MCPToolReference) -> (plugin: Plugin, title: String)? {
        guard call.server == Self.toolServer, let split = call.tool.range(of: "__") else { return nil }
        let key = call.tool[..<split.lowerBound]
        let name = call.tool[split.upperBound...]
        guard let plugin = items.values.first(where: { $0.key == key }),
            let tool = plugin.tools.first(where: { $0.name == name })
        else { return nil }
        return (plugin, "\(plugin.name) · \(tool.title)")
    }
}

extension SessionDetailModel {
    public func pluginLogo(of step: TimelineToolCall) -> (domain: DomainModel, plugin: Plugin)? {
        guard let call = step.mcp, let match = domainModel.plugins.match(call) else { return nil }
        return (domainModel, match.plugin)
    }

    /// A step's line: a plugin's tool by the names people know, every other tool as the agent titled it.
    public func title(of step: TimelineToolCall) -> String {
        step.mcp.flatMap(domainModel.plugins.toolName(for:)) ?? step.title
    }
}

extension Plugin {
    public var owner: String? { accounts == nil ? nil : account?.id }
    public var availableAccounts: [Account] { (accounts ?? []).filter { $0.problem != "duplicate_account" } }
    public var allDisabled: Bool {
        guard let accounts, !accounts.isEmpty else { return state == .disabled }
        return accounts.allSatisfy { $0.state == .disabled }
    }
    public func showing(_ member: Account) -> Plugin {
        var copy = self
        copy.account = PluginAccount(id: member.id, name: member.name)
        copy.state = .init(rawValue: member.state.rawValue)
        copy.login = member.login
        copy.version = member.version
        copy.problem = member.problem
        copy.lastEventAt = nil
        return copy
    }
}
