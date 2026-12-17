import AgentBridgeKit
import Foundation

extension SessionDetailModel {
    /// ABP deduplicates answers within a session across devices and transport retries.
    nonisolated static func asyncInputID(for itemID: String, attempt: Int = 0) -> String {
        attempt == 0 ? "async-reply:\(itemID)" : "async-retry:\(attempt):\(itemID)"
    }

    func nextAsyncInputID(for itemID: String) -> String {
        Self.asyncInputID(for: itemID, attempt: asyncAttempts[itemID] ?? 0)
    }

    /// A client may learn of a later attempt from a different device.
    func closeAsyncInput(_ inputID: String, for itemID: String, cancelled: Bool) {
        guard syncedAsyncReceipts[itemID] != .answered, localAsyncReceipts[itemID] != .answered else { return }
        let attempt: Int
        if inputID == Self.asyncInputID(for: itemID) {
            attempt = 0
        } else {
            let fields = inputID.split(separator: ":", maxSplits: 2)
            guard fields.count == 3, fields[0] == "async-retry", fields[2] == itemID,
                let index = Int(fields[1]), index > 0, index < Int.max,
                inputID == Self.asyncInputID(for: itemID, attempt: index)
            else { return }
            attempt = index
        }
        guard attempt >= asyncAttempts[itemID, default: 0] else { return }
        asyncAttempts[itemID] = attempt + 1
        syncedAsyncReceipts[itemID] = nil
        localAsyncReceipts[itemID] = cancelled ? nil : .failed
        asyncErrors[itemID] = cancelled ? nil : "failed"
    }

    /// Live inputs supersede the short-lived receipt returned by the write. Only delivery consumes the draft.
    func reconcileAsyncReplies(_ states: [String: TimelineAsyncReplyState]) {
        syncedAsyncReceipts = states
        for (id, state) in states {
            localAsyncReceipts[id] = nil
            if !state.allowsReply, asyncReplyTarget?.itemID == id { asyncReplyTarget = nil }
            if state == .answered { clearDeliveredDraft(id) } else if state != .failed { asyncErrors[id] = nil }
        }
    }

    private func clearDeliveredDraft(_ id: String) {
        asyncReplyDrafts[id] = nil
        asyncQuestionDrafts[id] = nil
        asyncErrors[id] = nil
        dismissedAsyncQuestions.remove(id)
    }

    /// A concurrent prompt and steer can carry the same answer. Only accept a matching server receipt.
    nonisolated static func existingAsyncReceipt(_ error: any Error, id: String, target: String) -> InputReceipt? {
        guard case CoveCallError.rpc(let rpc) = error, rpc.name == "idempotency_mismatch",
            let receipt = try? rpc.rawData?["current"]?.decode(as: InputReceipt.self),
            receipt.inputID == id, SessionProjector.asyncReplyTarget(ext: receipt.ext) == target
        else { return nil }
        return receipt
    }

    @discardableResult
    func receiveAsyncReply(_ receipt: InputReceipt, for id: String) -> Bool {
        guard receipt.inputID == nextAsyncInputID(for: id) else { return false }
        if let state = syncedAsyncReceipts[id], !state.allowsReply {
            return state == .answered || state == .queued || state == .sending
        }
        switch receipt.state {
        case .cancelled, .failed:
            closeAsyncInput(receipt.inputID, for: id, cancelled: receipt.state == .cancelled)
            return false
        case .delivered:
            localAsyncReceipts[id] = .answered
            clearDeliveredDraft(id)
        case .queued: localAsyncReceipts[id] = .queued
        case .sending: localAsyncReceipts[id] = .sending
        default:
            localAsyncReceipts[id] = .unconfirmed
            if asyncReplyTarget?.itemID == id { asyncReplyTarget = nil }
            return false
        }
        if asyncReplyTarget?.itemID == id { asyncReplyTarget = nil }
        return true
    }

    func canAnswerAsync(_ id: String) -> Bool {
        (syncedAsyncReceipts[id] ?? localAsyncReceipts[id])?.allowsReply != false
    }

    /// Editing one reply clears only that reply's last send failure.
    public func clearAsyncError(for itemID: String) {
        asyncErrors[itemID] = nil
    }

    public var activeAsyncQuestion: TimelineAsyncMessage? {
        asyncQuestions.last { q in
            q.replyState?.allowsReply != false && canAnswerAsync(q.itemID)
                && !dismissedAsyncQuestions.contains(q.itemID)
        }
    }

    public func asyncReplyState(for message: TimelineAsyncMessage) -> TimelineAsyncReplyState? {
        message.replyState ?? localAsyncReceipts[message.itemID]
    }

    public func openAsyncReply(_ message: TimelineAsyncMessage) {
        asyncReplyTarget = message
        clearAsyncError(for: message.itemID)
    }

    public func closeAsyncReply() {
        asyncReplyTarget = nil
    }

    public func dismissAsyncQuestion(_ itemID: String) {
        dismissedAsyncQuestions.insert(itemID)
        clearAsyncError(for: itemID)
    }

    public func reopenAsyncQuestion(_ itemID: String) {
        dismissedAsyncQuestions.remove(itemID)
        asyncQuestionDrafts[itemID]?.folded = false
    }
}
