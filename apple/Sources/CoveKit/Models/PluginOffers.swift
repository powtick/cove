import Foundation

/// A plugin that can be installed, and the library that has it.
public struct OfferedPlugin: Hashable, Sendable {
    public let library: PluginLibrary
    public let offer: PluginOffer

    public init(library: PluginLibrary, offer: PluginOffer) {
        self.library = library
        self.offer = offer
    }

    var source: PluginSource { .library(.init(library: library.id, path: offer.path)) }
}

/// Names a plugin of a library, for its page.
public struct ScopedOfferID: Hashable, Sendable {
    public let domainID: String
    public let libraryID: String
    public let path: String

    public init(domainID: String, offered: OfferedPlugin) {
        self.domainID = domainID
        libraryID = offered.library.id
        path = offered.offer.path
    }
}

/// What another version of a plugin asks for or brings that the installed one did not.
public struct PluginAdditions: Hashable, Sendable {
    public let hosts: [String]
    public let events: [String]
    public let tools: [String]
    /// Required settings, to fill in before it works again.
    public let settings: [String]

    /// Nil when nothing is added.
    init?(from before: PluginManifest, to after: PluginManifest) {
        let hosts = Set(before.hosts)
        let events = Set(before.events.map(\.type))
        let tools = Set(before.tools.map(\.name))
        let required = Set(before.config.filter { $0.required == true }.map(\.key))
        self.hosts = after.hosts.filter { !hosts.contains($0) }
        self.events = after.events.filter { !events.contains($0.type) }.map(\.name)
        self.tools = after.tools.filter { !tools.contains($0.name) }.map(\.title)
        settings = after.config.filter { $0.required == true && !required.contains($0.key) }.map(\.label)
        if self.hosts.isEmpty, self.events.isEmpty, self.tools.isEmpty, settings.isEmpty { return nil }
    }
}

extension DomainPlugins {
    /// What the libraries have that is not installed, by library.
    public var offered: [(library: PluginLibrary, plugins: [OfferedPlugin])] {
        let installed = Set(items.values.map(\.kind))
        return (libraries ?? []).compactMap { library in
            let offers = library.offers.filter { !installed.contains($0.manifest.id) }
            return offers.isEmpty ? nil : (library, offers.map { OfferedPlugin(library: library, offer: $0) })
        }
    }

    public func offered(_ id: ScopedOfferID) -> OfferedPlugin? {
        guard let library = libraries?.first(where: { $0.id == id.libraryID }),
            let offer = library.offers.first(where: { $0.path == id.path })
        else { return nil }
        return OfferedPlugin(library: library, offer: offer)
    }

    /// What an installed plugin's library has of it now.
    public func offered(for plugin: Plugin) -> OfferedPlugin? {
        guard let library = libraries?.first(where: { $0.id == plugin.library }),
            let offer = library.offers.first(where: { $0.manifest.id == plugin.kind })
        else { return nil }
        return OfferedPlugin(library: library, offer: offer)
    }

    /// The newer version of an installed plugin its library has, once the libraries are read.
    public func update(for plugin: Plugin) -> OfferedPlugin? {
        plugin.update == nil ? nil : offered(for: plugin)
    }

    public func isInstalling(_ offered: OfferedPlugin) -> Bool { installing.contains(offered.source) }
    public func isUpgrading(_ plugin: String) -> Bool { upgrading.contains(plugin) }

    /// `github-2` when `github` is taken: a short name that is free for another account.
    public func freeKey(for kind: String) -> String {
        let taken = Set(items.values.map(\.key))
        var number = 2
        while true {
            let end = "-\(number)"
            let key = kind.prefix(PluginRules.keyMaxLength - end.count) + end
            if !taken.contains(String(key)) { return String(key) }
            number += 1
        }
    }

    /// A library as an answer has it, in its place or as the last one.
    func accept(_ library: PluginLibrary) {
        var all = libraries ?? []
        if let at = all.firstIndex(where: { $0.id == library.id }) { all[at] = library } else { all.append(library) }
        libraries = all
    }
}
