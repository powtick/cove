// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

/// Stable reason for service_switch_failed, without node or agent output.
public enum ServiceSwitchReason: String, Codable, Hashable, Sendable, CaseIterable {
    case serviceRemoved = "service_removed"
    case notFound = "not_found"
    case hostUnreachable = "host_unreachable"
    case agentUnavailable = "agent_unavailable"
    case exitUnconfirmed = "exit_unconfirmed"
    case launchFailed = "launch_failed"
    case notResumable = "not_resumable"
    case alreadyLive = "already_live"
    case serviceNotForAgent = "service_not_for_agent"
    case invalidParams = "invalid_params"
    case `internal`
}
