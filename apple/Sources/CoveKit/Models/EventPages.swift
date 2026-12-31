import AgentBridgeKit
import Foundation
import Observation

/// Events read a page at a time. A page stands until the next one is there, and the last press counts. Every page is read
/// by its own cursor, so an older one stays where it is while newer events arrive.
@MainActor @Observable
public final class EventPages {
    public static let size = 10
    public private(set) var items: [PluginEvent] = []
    public private(set) var loaded = false
    public private(set) var failure: PluginFailure?
    /// How many come before the first one shown.
    public private(set) var offset = 0
    public var hasPrevious: Bool { shown.count > 1 }
    public private(set) var hasNext = false

    /// The cursors that led to the page shown and to the one asked for last, its own at the end.
    private var shown: [String]
    private var wanted: [String]
    private var next: String?
    private var turn = 0
    private let read: (_ after: String) async throws -> PluginEventsResult

    init(after: String, read: @escaping (_ after: String) async throws -> PluginEventsResult) {
        (shown, wanted, self.read) = ([after], [after], read)
    }

    public func open() async { await load(wanted) }
    public func forward() async { if let next { await load(shown + [next]) } }
    public func back() async { if shown.count > 1 { await load(shown.dropLast()) } }

    private func load(_ trail: [String]) async {
        guard let after = trail.last else { return }
        turn += 1
        let asked = turn
        wanted = trail
        do {
            let page = try await read(after)
            guard asked == turn else { return }
            (items, next, shown) = (page.items, page.next, trail)
            (loaded, failure, hasNext) = (true, nil, page.next != nil)
            offset = (trail.count - 1) * Self.size
        } catch {
            guard asked == turn else { return }
            failure = PluginFailure(error)
            wanted = shown
        }
    }
}
