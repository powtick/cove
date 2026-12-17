import Foundation

extension SessionDetailModel {
    /// ABP deduplicates answers within a session across devices and transport retries.
    nonisolated static func asyncInputID(for itemID: String) -> String {
        "async-reply:\(itemID)"
    }

    /// Editing one reply clears only that reply's last send failure.
    public func clearAsyncError(for itemID: String) {
        asyncErrors[itemID] = nil
    }

    public var activeAsyncQuestion: TimelineAsyncMessage? {
        asyncQuestions.last { q in
            q.replyState == nil && localAsyncReceipts[q.itemID] == nil && !dismissedAsyncQuestions.contains(q.itemID)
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
