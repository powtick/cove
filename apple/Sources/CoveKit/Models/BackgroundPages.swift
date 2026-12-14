import Foundation
import Observation

/// One open sheet destination. The hub returns newest first. This view always reads top to bottom.
@MainActor @Observable
public final class BackgroundPages {
    public struct Line: Hashable, Sendable {
        public let at: Date?
        public let text: String
    }

    public private(set) var lines: [Line] = []
    public private(set) var loading = false
    public private(set) var failure: SessionFailure?
    private var failedOlder = false
    private var after: String?
    public var hasMore: Bool { after != nil }
    private var generation = 0

    public init() {}

    public func retry(_ entry: BackgroundEntry, in session: SessionDetailModel) async {
        guard failure != nil else { return }
        await load(entry, in: session, older: failedOlder)
    }

    public func load(
        _ entry: BackgroundEntry, in session: SessionDetailModel, older: Bool = false, following: Bool = true
    ) async {
        // Keep the loaded history intact while reading it. A later revision has no forward cursor.
        guard older || following || lines.isEmpty,
            entry.group == .monitor || entry.group == .task,
            !older || (!loading && after != nil),
            session.background[entry.id] == entry
        else { return }
        let epoch = session.currentEpoch
        generation += 1
        let ticket = generation
        loading = true
        failure = nil
        defer { if generation == ticket { loading = false } }
        var cursor = older ? after : nil
        while !Task.isCancelled && ticket == generation && epoch == session.currentEpoch {
            do {
                let params = SessionTaskOutputParams(session: session.sessionID, task: entry.id, after: cursor)
                let page: [Line]
                let next: String?
                if entry.group == .monitor {
                    let result = try await session.client.call(CoveOps.sessionMonitorEvents, params)
                    page = result.items.reversed().map { Line(at: $0.at?.date, text: $0.text) }
                    next = result.next
                } else {
                    let result = try await session.client.call(CoveOps.sessionTaskOutput, params)
                    page = result.items.reversed().map { Line(at: nil, text: $0) }
                    next = result.next
                }
                guard !Task.isCancelled, generation == ticket, session.currentEpoch == epoch,
                    session.background[entry.id] == entry
                else { return }
                lines = cursor == nil ? page : page + lines
                after = next
                return
            } catch {
                guard !Task.isCancelled, generation == ticket, session.currentEpoch == epoch else { return }
                if cursor != nil && SessionFailure.rpcError(error)?.matches(.invalidParams) == true {
                    // A new tool revision invalidated this tail. Discard the old page and start at its head.
                    after = nil
                    cursor = nil
                    lines = []
                    continue
                }
                failedOlder = cursor != nil
                failure = .init(action: .readBackground, error: error, machine: session.header.deviceName)
                return
            }
        }
    }
}
