/// Consecutive steps share one stack. A message or receipt between them stays at its original position.
public enum TurnStep: Identifiable, Hashable, Sendable {
    case commentary(id: String, text: String, streaming: Bool)
    case created(SessionCreation)
    case tool(TimelineToolCall)
    case batch([TimelineToolCall])
    case thinking(id: String, text: String, durationMs: Int?)

    public var id: String {
        switch self {
        case .created(let row): "created-\(row.peer.id)"
        case .tool(let call): call.id
        case .batch(let calls): "batch-" + (calls.first?.id ?? "")
        case .thinking(let id, _, _), .commentary(let id, _, _): id
        }
    }
}

public struct TurnActivity: Hashable, Sendable {
    public let id: String
    public let kind: TimelineToolCall.Kind
    public let object: String?
    public let since: String
}

extension TurnStep {
    fileprivate var batchKind: TimelineToolCall.Kind? {
        guard case .tool(let call) = self, !call.staysVisible, call.status == .completed else { return nil }
        switch call.kind {
        case .read, .search, .fetch, .webSearch: return call.kind
        default: return nil
        }
    }

    fileprivate static func batched(_ steps: [TurnStep]) -> [TurnStep] {
        var result: [TurnStep] = []
        var calls: [TimelineToolCall] = []
        func flush() {
            guard let first = calls.first else { return }
            result.append(calls.count > 1 ? .batch(calls) : .tool(first))
            calls = []
        }
        for step in steps {
            if step.batchKind != calls.first?.kind { flush() }
            if case .tool(let call) = step, step.batchKind != nil {
                calls.append(call)
            } else {
                result.append(step)
            }
        }
        flush()
        return result
    }
}

extension TimelineTurn {
    public typealias StepGroups = (firstID: String?, groups: [String: [TurnStep]], exceptions: [TurnStep])

    /// Index each consecutive run at its own position. Only the first run carries the turn duration.
    public func stepGroups(live: Bool = false) -> StepGroups {
        var exceptions: [TurnStep] = []
        var groups: [String: [TurnStep]] = [:]
        var firstID: String?
        var currentID: String?
        for item in items {
            if live && item.id == activity?.id { continue }
            let step: TurnStep
            switch item {
            case .created(let row): step = .created(row)
            case .toolCall(let call):
                step = .tool(call)
                if call.staysVisible { exceptions.append(step) }
            case .reasoning(let id, let text, let durationMs):
                step = .thinking(id: id, text: text, durationMs: durationMs)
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
        return (firstID, groups.mapValues(TurnStep.batched), exceptions)
    }
}
