import CoveKit
import SwiftUI

enum ToolLabels {
    static func progress(_ activity: TurnActivity) -> String {
        let verb: String =
            switch activity.kind {
            case .read: String(localized: "Reading")
            case .write, .edit: String(localized: "Editing")
            case .search: String(localized: "Searching")
            case .webSearch: String(localized: "Searching the web")
            case .fetch: String(localized: "Fetching")
            case .think: String(localized: "Thinking")
            case .execute: String(localized: "Running command")
            case .task: String(localized: "Running task")
            default: String(localized: "Working")
            }
        return [verb, activity.object].compactMap { $0 }.joined(separator: " ")
    }
}
