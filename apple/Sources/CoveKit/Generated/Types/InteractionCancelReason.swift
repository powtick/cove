// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

/// Known reasons for cancelling an interaction. Unknown or missing reasons use the generic
/// cancellation label.
public enum InteractionCancelReason: String, Codable, Hashable, Sendable, CaseIterable {
    case interrupted
    case sessionClosed = "session_closed"
    case hostRemoved = "host_removed"
    case turnEnded = "turn_ended"
}
