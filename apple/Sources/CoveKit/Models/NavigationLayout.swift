import Foundation

/// This device's topic and session list order and pins (design/components.md §1 “Order and pins”), kept by
/// `LocalConfigStore` under ``storeKey`` and never sent to a hub. Every id is domain-qualified, so the same id on two
/// hubs is two items; the same shape as the desktop's `cove.navigation.v1` (`design/fixtures/navigation.js`).
public struct NavigationLayout: Codable, Equatable, Sendable {
    public static let storeKey = "cove.navigation.v1"

    /// Pinned repositories, first on top.
    public var pins: [String]
    /// Each sibling group's order (``OrderKey``), hidden items keeping their slots.
    public var orders: [String: [String]]

    public init(pins: [String] = [], orders: [String: [String]] = [:]) {
        self.pins = pins
        self.orders = orders
    }

    /// A saved layout read field by field, as the desktop's `parseLayout`: what can't be read (no data, a missing or
    /// broken field, a group that isn't a list of ids) is dropped and the rest kept; duplicates dropped.
    public static func parse(_ data: Data?) -> NavigationLayout {
        guard let data, let raw = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
            return .init()
        }
        let ids = { (value: Any?) in (value as? [Any])?.compactMap { $0 as? String }.uniqued() }
        let groups = (raw["orders"] as? [String: Any]) ?? [:]
        return NavigationLayout(pins: ids(raw["pins"]) ?? [], orders: groups.compactMapValues(ids))
    }

    public var data: Data? { try? JSONEncoder().encode(self) }

    /// Unlisted items keep their natural order, before saved topics and after other saved siblings.
    public func ordered<T>(_ key: OrderKey, _ items: [T], id: (T) -> String) -> [T] {
        let order = key == .pins ? pins : orders[key.rawValue] ?? []
        let rank = Dictionary(order.enumerated().map { ($1, $0) }, uniquingKeysWith: { first, _ in first })
        let unlisted = key == .topics ? -1 : order.count
        return items.enumerated()
            .sorted {
                (rank[id($0.element)] ?? unlisted, $0.offset) < (rank[id($1.element)] ?? unlisted, $1.offset)
            }
            .map(\.element)
    }

    /// Moves one item among its visible siblings; `all` is the whole group in its current order, hidden items (a
    /// repository shown under Pinned, a device whose repositories are all pinned) included, so they keep their slots,
    /// as do saved ids the client doesn't see now (a domain still connecting). Nil when nothing moves.
    public func moving(_ place: NavigationPlace, to target: Int) -> NavigationLayout? {
        let visible = place.visible
        guard let from = visible.firstIndex(of: place.id), from != target, visible.indices.contains(target),
            Set(visible).isSubset(of: place.all)
        else { return nil }
        var moved = visible
        moved.insert(moved.remove(at: from), at: target)
        let shown = Set(visible)
        let saved = place.key == .pins ? pins : orders[place.key.rawValue] ?? []
        let known = Set(saved)
        let unlisted = place.all.filter { !known.contains($0) }
        let full = place.key == .topics ? unlisted + saved : saved + unlisted
        var next = moved.makeIterator()
        let all = full.map { shown.contains($0) ? next.next() ?? $0 : $0 }
        var layout = self
        if place.key == .pins { layout.pins = all } else { layout.orders[place.key.rawValue] = all }
        return layout
    }

    /// Pins a repository on top of Pinned, or unpins it; its slot under its device stays as it was.
    public func togglingPin(_ repo: String) -> NavigationLayout {
        var layout = self
        layout.pins = pins.contains(repo) ? pins.filter { $0 != repo } : [repo] + pins
        return layout
    }
}

/// A group of siblings, the only place an item can move within.
public struct OrderKey: Hashable, Sendable {
    public let rawValue: String
    public static let topics = OrderKey(rawValue: "topics")
    public static let pins = OrderKey(rawValue: "pins")
    /// Every device, whatever its domain.
    public static let devices = OrderKey(rawValue: "devices")
    /// Before 2026-12-28 the devices were ordered within their domain, and the domains among themselves: that order is
    /// where ``devices`` starts from. Only read.
    static let domains = OrderKey(rawValue: "domains")
    static func devices(of domain: String) -> OrderKey { .init(rawValue: "devices/\(domain)") }
    public static func repos(_ device: String) -> OrderKey { .init(rawValue: "repos/\(device)") }
    public static func branches(_ repo: String) -> OrderKey { .init(rawValue: "branches/\(repo)") }
    public static func sessions(_ branch: String) -> OrderKey { .init(rawValue: "sessions/\(branch)") }
}

/// Where a row sits among its siblings: its group, its id there, the whole group and the ones on screen.
public struct NavigationPlace: Equatable, Sendable {
    public let key: OrderKey
    public let id: String
    public let all: [String]
    public let visible: [String]
}

/// Where a lifted block lands among its siblings (the desktop's `design/interaction/list-slots.js`): the next sibling
/// yields once the block covers half of it, a farther one once the finger passes its top, one above once the
/// block's top passes its middle.
public enum ListSlots {
    public struct Block: Equatable, Sendable {
        public let top: CGFloat
        public let size: CGFloat
        public init(top: CGFloat, size: CGFloat) {
            self.top = top
            self.size = size
        }
    }

    static let past: CGFloat = 6

    public static func slot(_ blocks: [Block], from: Int, top: CGFloat, pointer: CGFloat) -> Int {
        guard blocks.indices.contains(from) else { return from }
        let home = blocks[from]
        var target = from
        if blocks.indices.contains(from + 1), top + home.size >= blocks[from + 1].top + blocks[from + 1].size / 2 {
            target = from + 1
        }
        for index in blocks.indices where index > from && pointer >= blocks[index].top + past { target = index }
        for index in blocks.indices.reversed() where index < from && top <= blocks[index].top + blocks[index].size / 2 {
            target = index
        }
        return target
    }

}

extension Array where Element: Hashable {
    fileprivate func uniqued() -> [Element] {
        var seen = Set<Element>()
        return filter { seen.insert($0).inserted }
    }
}
