import AgentBridgeKit
import Foundation

/// Client-side failure returned when awaiting a typed `_cove/*` or ABP RPC call.
public enum CoveCallError: Error, Equatable, Sendable {
    /// Connection is not yet ready (`initialize` + `_cove/hello` have not completed).
    case notConnected
    /// Encoding request parameters failed.
    case encodingFailed(String)
    /// Decoding the response payload into the expected generated result type failed.
    case decodingFailed(String)
    /// Request exceeded its timeout before the hub replied.
    case timedOut
    /// Connection dropped before the hub replied.
    case disconnected
    /// Hub returned a structured JSON-RPC error.
    case rpc(CoveRPCError)
}

extension CoveCallError: LocalizedError {
    public var errorDescription: String? { presentation.localizedMessage }

    var isConnectionLoss: Bool {
        switch presentation {
        case .notConnected, .disconnected, .timedOut: true
        default: false
        }
    }

    /// Only stable protocol identifiers select copy. Internal diagnostics and payloads stay out of the UI.
    public var presentation: CoveActionErrorKind {
        switch self {
        case .notConnected: .notConnected
        case .disconnected: .disconnected
        case .timedOut: .timedOut
        case .encodingFailed: .invalidRequest
        case .decodingFailed: .unreadableResponse
        case .rpc(let rpc): Self.classifyRPC(rpc.name)
        }
    }

    static func classifyRPC(_ name: String?) -> CoveActionErrorKind {
        switch name {
        case "not_connected": .notConnected
        case "connection_lost": .disconnected
        case CoveErrorName.hostUnreachable.rawValue, "node_offline": .hostUnreachable
        case CoveErrorName.launchFailed.rawValue: .launchFailed
        case CoveErrorName.agentUnavailable.rawValue: .agentUnavailable
        case CoveErrorName.branchExists.rawValue: .branchExists
        case CoveErrorName.gitFailed.rawValue: .gitFailed
        case CoveErrorName.worktreeCreatedSessionFailed.rawValue: .worktreeCreatedSessionFailed
        case CoveErrorName.pathDenied.rawValue: .pathDenied
        case CoveErrorName.notFound.rawValue: .notFound
        case CoveErrorName.conflict.rawValue: .conflict
        case CoveErrorName.nameTaken.rawValue: .nameTaken
        case CoveErrorName.backupInProgress.rawValue: .backupInProgress
        case CoveErrorName.dirUnwritable.rawValue: .dirUnwritable
        case CoveErrorName.invalidSettings.rawValue: .invalidSettings
        case CoveErrorName.isCurrentClient.rawValue: .isCurrentClient
        case CoveErrorName.forbidden.rawValue: .forbidden
        case "not_idle": .configurationBusy
        case "dialog_gone": .cardUnconfirmed
        case "interaction_resolving": .cardSubmitting
        case "timeout", "timed_out": .timedOut
        case "invalid_params": .invalidRequest
        default: .requestFailed
        }
    }
}

extension CoveRPCError: LocalizedError {
    public var errorDescription: String? { CoveCallError.rpc(self).errorDescription }
}

extension CoveActionErrorKind {
    public var localizedMessage: String {
        switch self {
        case .notConnected: NSLocalizedString("Not connected to the hub", comment: "")
        case .disconnected: NSLocalizedString("The connection closed before a reply arrived", comment: "")
        case .timedOut: NSLocalizedString("The request timed out", comment: "")
        case .configurationBusy:
            NSLocalizedString("Wait for the current turn to finish before changing this setting", comment: "")
        case .cardUnconfirmed: NSLocalizedString("The agent’s request could not be confirmed. Try again.", comment: "")
        case .cardSubmitting: NSLocalizedString("Submitting the response", comment: "")
        case .hostUnreachable: NSLocalizedString("Device is offline", comment: "")
        case .launchFailed: NSLocalizedString("The agent could not start on the device", comment: "")
        case .agentUnavailable: NSLocalizedString("The selected agent is unavailable on the device", comment: "")
        case .branchExists: NSLocalizedString("A branch with that name already exists", comment: "")
        case .gitFailed: NSLocalizedString("Git could not complete the operation", comment: "")
        case .worktreeCreatedSessionFailed:
            NSLocalizedString("The worktree was created, but the session could not start", comment: "")
        case .invalidRequest: NSLocalizedString("The request could not be sent", comment: "")
        case .unreadableResponse: NSLocalizedString("Cove could not read the reply", comment: "")
        case .requestFailed: NSLocalizedString("The operation could not be completed", comment: "")
        case .pathDenied: NSLocalizedString("Access to this folder is denied", comment: "")
        case .notFound: NSLocalizedString("Item not found", comment: "")
        case .conflict: NSLocalizedString("Updated elsewhere. Reload and try again.", comment: "")
        case .nameTaken: NSLocalizedString("That name is already in use", comment: "")
        case .backupInProgress: NSLocalizedString("A backup is already running", comment: "")
        case .dirUnwritable: NSLocalizedString("Backup directory is not writable", comment: "")
        case .invalidSettings: NSLocalizedString("Invalid setting value", comment: "")
        case .isCurrentClient: NSLocalizedString("Use Leave Domain to disconnect this device", comment: "")
        case .forbidden: NSLocalizedString("Permission denied", comment: "")
        case .message(let text): text
        }
    }
}
