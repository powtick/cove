import AgentBridgeKit
import Foundation

/// Disposition produced by ``TopicWatchTracker`` when validating an incoming `_cove/changed` notification.
public enum TopicChangeDisposition: Equatable, Sendable {
    /// Event is the next expected sequence (or from a non-replay topic) and should be applied.
    case apply(ChangedParams)
    /// Event was already processed (`seq <= lastCursor.seq` in the same epoch) and can be safely dropped.
    case duplicate
    /// Event arrived while the topic is awaiting a list re-fetch (`needsReset`); buffered inside the tracker.
    case buffered
    /// Sequence gap or epoch mismatch detected; caller must re-fetch the topic list and complete the reset.
    case needsReset(TopicKey)
    /// Notification is for an unknown topic from a newer hub; ignore safely.
    case ignoredUnknown
}

/// Outcome of atomically completing a topic reset against a freshly fetched list snapshot cursor.
public enum TopicResetCompletion: Equatable, Sendable {
    /// Buffered deltas after `baseline` were contiguous; the tracker cursor is now `finalCursor` and
    /// `needsReset` is cleared. Caller must apply `drained` in order.
    case completed(drained: [ChangedParams], finalCursor: Cursor)
    /// Buffered deltas contained a gap, a newer epoch, or overflowed; the tracker stays in `needsReset`
    /// with an empty buffer and caller must re-fetch the topic list again.
    case retryRequired
}

/// Pure state tracker for `_cove/watch` subscriptions, cursors, deduplication, and reconnect re-subscription.
public struct TopicWatchTracker: Sendable {
    private static let maxResetBufferCount = 4_096

    private struct ActiveWatch: Sendable {
        var cursor: Cursor?
        var live: Bool?
        /// True after `reset: true` or a sequence/epoch gap until the caller finishes re-fetching the
        /// topic snapshot and commits via ``completeReset(baseline:for:)``.
        var needsReset: Bool = false
        /// Notifications received while `needsReset == true`, held on the wire actor to eliminate drain races.
        var resetBuffer: [ChangedParams] = []
        /// True if `resetBuffer` exceeded its safety cap while resetting.
        var resetBufferOverflowed: Bool = false
    }

    private var watches: [TopicKey: ActiveWatch] = [:]

    public init() {}

    /// Registers desired subscriptions (typically before sending `_cove/watch`).
    public mutating func register(
        _ key: TopicKey,
        after: Cursor? = nil,
        live: Bool? = nil
    ) -> WatchParams.Subscription {
        let existing = watches[key]
        let inheritedCursor = (existing?.needsReset == true) ? nil : existing?.cursor
        let effectiveAfter = key.topic.supportsReplay ? (after ?? inheritedCursor) : nil
        watches[key] = ActiveWatch(
            cursor: effectiveAfter,
            live: live ?? existing?.live,
            needsReset: false
        )
        return WatchParams.Subscription(
            topic: key.topic.watchParamTopic,
            key: key.key,
            after: effectiveAfter,
            live: key.topic == .deviceResources ? (live ?? existing?.live) : nil
        )
    }

    /// Removes subscriptions from the desired set.
    public mutating func unregister(_ keys: [TopicKey]) -> UnwatchParams {
        for key in keys {
            watches.removeValue(forKey: key)
        }
        return UnwatchParams(
            subscriptions: keys.map {
                UnwatchParams.Subscription(topic: $0.topic.unwatchParamTopic, key: $0.key)
            }
        )
    }

    /// Records the server's `_cove/watch` acknowledgement and returns keys whose `reset` flag was `true`.
    ///
    /// Per `docs/architecture/api.md` §4.1 and §4.2, the `cursor` returned in `_cove/watch` is the
    /// stream's current position, NOT the client's applied position:
    /// - When `reset == false` and the request sent `after`, missed `_cove/changed` frames arrive
    ///   AFTER the reply (`after.seq < seq <= ack.cursor.seq`), so the local cursor MUST remain at
    ///   `after` until each replayed change advances it.
    /// - When `reset == true`, the subscription remains active on the hub, local cursor is cleared,
    ///   and the topic is marked `needsReset` until a fresh list fetch completes.
    public mutating func applyWatchResult(
        _ result: WatchResult,
        requestedAfter: Set<TopicKey> = []
    ) -> [TopicKey] {
        var resets: [TopicKey] = []
        for sub in result.subscriptions {
            let key = TopicKey(watchResult: sub)
            guard var existing = watches[key] else {
                // Topic was unwatched while `_cove/watch` was in flight; do not resurrect it.
                continue
            }

            if sub.reset || existing.needsReset {
                existing.cursor = nil
                existing.needsReset = true
                existing.resetBuffer.removeAll()
                existing.resetBufferOverflowed = false
                watches[key] = existing
                resets.append(key)
                continue
            }

            if !key.topic.supportsReplay {
                existing.cursor = sub.cursor
                existing.needsReset = false
                watches[key] = existing
                continue
            }

            let sentAfter = requestedAfter.contains(key) || existing.cursor != nil
            if !sentAfter {
                // Fresh subscription without `after`: future changes start after `sub.cursor`.
                // With `after`, the local cursor stays there so post-reply replayed changes apply in order.
                existing.cursor = sub.cursor
            }
            existing.needsReset = false
            watches[key] = existing
        }
        return resets
    }

    /// Updates a topic's baseline cursor directly (e.g. initial cache hydration before connecting).
    public mutating func setCursor(_ cursor: Cursor, for key: TopicKey) {
        var existing = watches[key] ?? ActiveWatch(cursor: nil, live: nil)
        existing.cursor = cursor
        existing.needsReset = false
        existing.resetBuffer.removeAll()
        existing.resetBufferOverflowed = false
        watches[key] = existing
    }

    /// Atomically commits a fresh list fetch's `baseline` cursor and drains contiguous buffered deltas.
    ///
    /// Keeps the tracker's cursor advancing in lockstep with the wire stream so live changes arriving
    /// immediately after `completeReset` see `finalCursor` and never trigger a spurious gap.
    public mutating func completeReset(baseline: Cursor, for key: TopicKey) -> TopicResetCompletion {
        var state = watches[key] ?? ActiveWatch(cursor: nil, live: nil)
        if state.resetBufferOverflowed {
            state.cursor = nil
            state.needsReset = true
            state.resetBuffer.removeAll()
            state.resetBufferOverflowed = false
            watches[key] = state
            return .retryRequired
        }

        let buffered = state.resetBuffer
        var bySeq: [Int: ChangedParams] = [:]
        for change in buffered {
            guard let incoming = change.cursor else { continue }
            if incoming.epoch > baseline.epoch {
                // Hub restarted again while the list was being fetched; refetch in the newer epoch.
                state.cursor = nil
                state.needsReset = true
                state.resetBuffer.removeAll()
                watches[key] = state
                return .retryRequired
            }
            guard incoming.epoch == baseline.epoch, incoming.seq > baseline.seq else { continue }
            bySeq[incoming.seq] = change
        }

        var drained: [ChangedParams] = []
        var expectedSeq = baseline.seq + 1
        for seq in bySeq.keys.sorted() {
            if seq != expectedSeq {
                state.cursor = nil
                state.needsReset = true
                state.resetBuffer.removeAll()
                watches[key] = state
                return .retryRequired
            }
            if let change = bySeq[seq] {
                drained.append(change)
                expectedSeq += 1
            }
        }

        let finalCursor = drained.last?.cursor ?? baseline
        state.cursor = finalCursor
        state.needsReset = false
        state.resetBuffer.removeAll()
        state.resetBufferOverflowed = false
        watches[key] = state
        return .completed(drained: drained, finalCursor: finalCursor)
    }

    /// Forgets the topics the hub no longer has, without asking it.
    public mutating func retain(where has: (CoveTopic) -> Bool) {
        watches = watches.filter { has($0.key.topic) }
    }

    /// Drops buffered deltas from a closed connection while preserving `needsReset` for reconnect.
    public mutating func clearResetBuffers() {
        for key in watches.keys {
            watches[key]?.resetBuffer.removeAll()
            watches[key]?.resetBufferOverflowed = false
        }
    }

    /// Returns whether a topic is currently registered for watching.
    public func isWatched(_ key: TopicKey) -> Bool {
        watches[key] != nil
    }

    /// Returns whether a topic is currently awaiting a list re-fetch after reset or gap.
    public func needsReset(_ key: TopicKey) -> Bool {
        watches[key]?.needsReset ?? false
    }

    /// Returns the last known cursor for a topic, if any.
    public func cursor(for key: TopicKey) -> Cursor? {
        watches[key]?.cursor
    }

    /// Returns the configured `live` flag for a watched topic, if any.
    public func liveFlag(for key: TopicKey) -> Bool? {
        watches[key]?.live
    }

    /// Returns all currently tracked subscriptions ready to send in `_cove/watch` after reconnect.
    public func resubscribeParams() -> WatchParams {
        let sorted = watches.keys.sorted { $0.storageKey < $1.storageKey }
        let subs = sorted.compactMap { key -> WatchParams.Subscription? in
            guard let state = watches[key] else { return nil }
            let afterCursor = (key.topic.supportsReplay && !state.needsReset) ? state.cursor : nil
            return WatchParams.Subscription(
                topic: key.topic.watchParamTopic,
                key: key.key,
                after: afterCursor,
                live: key.topic == .deviceResources ? state.live : nil
            )
        }
        return WatchParams(subscriptions: subs)
    }

    /// Validates an incoming `_cove/changed` notification against the tracked cursor.
    public mutating func receive(_ change: ChangedParams) -> TopicChangeDisposition {
        guard let key = change.topicKey, let incomingCursor = change.cursor else {
            return .ignoredUnknown
        }

        guard var state = watches[key] else {
            // Never resurrect an unwatched or unregistered topic on late notifications.
            return .ignoredUnknown
        }

        if !key.topic.supportsReplay {
            state.cursor = incomingCursor
            watches[key] = state
            return .apply(change)
        }

        if state.needsReset {
            if state.resetBuffer.count < Self.maxResetBufferCount {
                state.resetBuffer.append(change)
            } else {
                state.resetBufferOverflowed = true
            }
            watches[key] = state
            return .buffered
        }

        guard let current = state.cursor else {
            state.cursor = incomingCursor
            watches[key] = state
            return .apply(change)
        }

        if incomingCursor.epoch != current.epoch {
            state.cursor = nil
            state.needsReset = true
            state.resetBuffer = [change]
            state.resetBufferOverflowed = false
            watches[key] = state
            return .needsReset(key)
        }

        if incomingCursor.seq <= current.seq {
            return .duplicate
        }

        if incomingCursor.seq > current.seq + 1 {
            state.cursor = nil
            state.needsReset = true
            state.resetBuffer = [change]
            state.resetBufferOverflowed = false
            watches[key] = state
            return .needsReset(key)
        }

        state.cursor = incomingCursor
        watches[key] = state
        return .apply(change)
    }
}
