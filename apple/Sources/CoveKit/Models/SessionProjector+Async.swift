import AgentBridgeKit
import Foundation

extension SessionProjector {
    /// Non-`_cove` extension namespace carried verbatim by the hub and bridge onto PendingInput and user_message items.
    public static let asyncExtKey = "_cove_async"

    public static func asyncReplyExt(itemID: String) -> Ext {
        [asyncExtKey: .object(["reply_to": .string(itemID)])]
    }

    public static func asyncReplyTarget(ext: Ext?) -> String? {
        guard let ns = ext?[asyncExtKey], case .object(let fields) = ns,
            case .string(let target) = fields["reply_to"], !target.isEmpty
        else { return nil }
        return target
    }

    /// A delivered message wins even if a pending input still appears in the same snapshot.
    static func projectAsyncReplyStates(snapshot: SessionSnapshot?) -> [String: TimelineAsyncReplyState] {
        guard let snapshot else { return [:] }
        var states: [String: TimelineAsyncReplyState] = [:]
        for item in snapshot.items where item.hidden != true {
            guard case .userMessage = item.body, let target = asyncReplyTarget(ext: item.ext) else { continue }
            states[target] = .answered
        }
        for input in snapshot.inputs {
            guard let target = asyncReplyTarget(ext: input.ext), states[target] != .answered else { continue }
            switch input.state {
            case .delivered: states[target] = .answered
            case .queued: states[target] = .queued
            case .sending: states[target] = .sending
            case .failed: states[target] = input.retryable == true ? .retryInQueue : .failed
            case .cancelled: states[target] = .failed
            default: states[target] = .unconfirmed
            }
        }
        return states
    }

    /// Formats selected options and custom text into a natural ordinary user message.
    public static func formatAsyncAnswer(
        questions: [TimelineAsyncQuestion],
        answers: [AsyncAnswerDraft]
    ) -> String {
        let filled: [(title: String, value: String)] = questions.enumerated().compactMap { idx, q in
            let draft = idx < answers.count ? answers[idx] : AsyncAnswerDraft()
            let custom = draft.text.trimmingCharacters(in: .whitespacesAndNewlines)
            let picked: String
            if let sel = draft.selected, sel >= 0, sel < q.options.count {
                picked = q.options[sel].trimmingCharacters(in: .whitespacesAndNewlines)
            } else {
                picked = ""
            }
            let value: String
            if !picked.isEmpty && !custom.isEmpty {
                value = "\(picked) — \(custom)"
            } else {
                value = custom.isEmpty ? picked : custom
            }
            guard !value.isEmpty else { return nil }
            return (q.title, value)
        }
        guard !filled.isEmpty else { return "" }
        if questions.count == 1 { return filled[0].value }
        return filled.map { "\($0.title)\n\($0.value)" }.joined(separator: "\n\n")
    }
}
