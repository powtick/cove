import CoveKit

/// A single stable identity space across pending messages and turns, without copying either array.
struct TimelineRows: RandomAccessCollection {
    let turns: [TimelineTurn]
    let messages: [SendingMessageProjection]

    var startIndex: Int { 0 }
    var endIndex: Int { turns.count + messages.count }

    subscript(index: Int) -> Row {
        index < turns.count ? .turn(index, turns[index]) : .pending(messages[index - turns.count])
    }

    enum Row: Identifiable {
        case turn(Int, TimelineTurn)
        case pending(SendingMessageProjection)

        var id: String {
            switch self {
            case .turn(_, let turn): turn.scrollID
            case .pending(let message): message.scrollID
            }
        }
    }
}
