/// Consecutive process items share one chronological stack. Tool calls never merge and running calls stay in place.
public enum TurnStep: Identifiable, Hashable, Sendable {
    case commentary(id: String, text: String, streaming: Bool)
    case created(SessionCreation)
    case tool(TimelineToolCall)
    case thinking(id: String, text: String, isSummary: Bool, durationMs: Int?, streaming: Bool, startedAtISO: String?)

    public var id: String {
        switch self {
        case .created(let row): "created-\(row.peer.id)"
        case .tool(let call): call.id
        case .thinking(let id, _, _, _, _, _), .commentary(let id, _, _): id
        }
    }

    /// True for still-actionable items (background cards and pending approvals) that stay visible when collapsed.
    public var staysVisible: Bool {
        guard case .tool(let call) = self else { return false }
        return call.staysVisible
    }
}

public struct TurnActivity: Hashable, Sendable {
    public let id: String
    public let kind: TimelineToolCall.Kind
    public let object: String?
    public let since: String
}

extension TimelineTurn {
    public typealias StepGroups = (firstID: String?, groups: [String: [TurnStep]], exceptions: [TurnStep])

    /// Index each consecutive process run at its own chronological position without merging or hiding running calls.
    public func stepGroups(live: Bool = false) -> StepGroups {
        var exceptions: [TurnStep] = []
        var groups: [String: [TurnStep]] = [:]
        var firstID: String?
        var currentID: String?
        for item in items {
            let step: TurnStep
            switch item {
            case .created(let row): step = .created(row)
            case .toolCall(let call):
                step = .tool(call)
                if call.staysVisible { exceptions.append(step) }
            case .reasoning(let id, let text, let isSummary, let durationMs, let streaming, let startedAtISO):
                step = .thinking(
                    id: id, text: text, isSummary: isSummary, durationMs: durationMs, streaming: streaming,
                    startedAtISO: startedAtISO)
            case .commentary(let id, let text, let streaming):
                step = .commentary(id: id, text: text, streaming: streaming)
            default:
                currentID = nil
                continue
            }
            let key = currentID ?? item.id
            currentID = key
            firstID = firstID ?? key
            groups[key, default: []].append(step)
        }
        return (firstID, groups, exceptions)
    }
}
