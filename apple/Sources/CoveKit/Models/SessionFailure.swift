import AgentBridgeKit
import Foundation

/// ABP input errors outside the generated Cove operation names.
enum InputErrorName {
    static let commandInteractive = "command_interactive"
    static let commandUnknown = "command_unknown"
    static let queueFull = "queue_full"
    static let notEditable = "input_not_editable"
}

/// Something the open session failed to do, said once where it happened (`design/states.md` §1): one sentence
/// “Couldn't + action: reason” and the details (error name, code, the hub's own words) that only show when asked for.
public struct SessionFailure: Hashable, Sendable {
    /// What the person was doing: the “Couldn't + action” half of the sentence.
    public enum Action: Hashable, Sendable {
        case open
        case refresh
        case send
        case resumeQueue
        case steer
        case withdraw
        case interrupt
        case stopBackground
        case readBackground
        case changeSetting
        case answer
        case rename
        case close
        case resume
        case rewind
        case fork
        case attach
        /// The agent or its session stopped on its own (an error item, the process quitting).
        case continueSession
        /// The new-session page's `session/create`.
        case create
        case startAgent
        case createBranch
        case checkOut
        case changeWorktree
        /// The new worktree was made but the session in it did not start: the sentence stands alone.
        case keptWorktree
        case importProject
        case openFolder
        case loadBranches
        case addNode, removeNode, updateDevices
        case setUpAgent(AgentSetupKind)
        case saveAutomation, changeAutomation
        case changeTopic
        case homeFailure(code: TopicHomeReason?)
        case updateNode(String)
        /// The topic got its next main session from another device: the sentence stands alone.
        case replaced, replacedKept
    }

    /// Why, when it is known; an unknown reason leaves only “Couldn't + action” and the original goes to the details.
    public enum Reason: Hashable, Sendable {
        case unconfirmed(agent: String)
        case hubNoReply
        case deviceOffline(machine: String)
        case dialogGone
        case attachmentExpired
        case recovering
        case queueFull
        case commandInteractive
        case commandUnknown
        case serviceSwitchFailed
        case switchRefused(target: String, previous: String?, cause: ServiceSwitchReason?)
        case unknownSubagent, invalidTarget, agentNotIdle
        case unknownTask, notStoppable, stopInvalidTarget, stopAllUnavailable
        case agentBusy
        case gone
        case forbidden
        case unreadableReply
        case tooManyAttachments(max: Int)
        case attachmentsUnsupported
        case agentUnavailableHere
        case branchExists
        case folderExists
        case gitFailed
        case changedElsewhere
        case timeOver, timePassed
        case noMatchingEvent
        case runStarted
    }

    public let action: Action
    public let reason: Reason?
    public let details: String

    public init(action: Action, reason: Reason?, details: String = "") {
        self.action = action
        self.reason = reason
        self.details = details
    }

    /// A failed call: the reason comes from the stable error name only, never from the hub's wording.
    public init(action: Action, error: any Error, machine: String) {
        let kind = SessionWorkspaceService.classifyError(error)
        let reason: Reason? =
            switch action {
            case .send: Self.sendReason(Self.rpcError(error)?.name)
            case .importProject where Self.rpcError(error)?.matches(.fileExists) == true: .folderExists
            default: nil
            }
        self.init(
            action: action, reason: reason ?? Self.reason(for: kind, machine: machine), details: Self.details(of: error)
        )
    }

    static func delivery(_ state: InputState, agent: String, machine: String, error: PendingInput.ErrorInfo? = nil)
        -> SessionFailure?
    {
        let details = error.map { "\($0.name)\n\($0.message)" } ?? ""
        switch state {
        case .unknown: return SessionFailure(action: .send, reason: .unconfirmed(agent: agent), details: details)
        case .failed, .cancelled:
            let reason =
                sendReason(error?.name) ?? Self.reason(for: CoveCallError.classifyRPC(error?.name), machine: machine)
            return SessionFailure(action: .send, reason: reason, details: details)
        default: return nil
        }
    }

    private static func sendReason(_ name: String?) -> Reason? {
        switch name {
        case CoveErrorName.attachmentUnavailable.rawValue: .attachmentExpired
        case "store_failed": .recovering
        case InputErrorName.queueFull: .queueFull
        case InputErrorName.commandInteractive: .commandInteractive
        case InputErrorName.commandUnknown: .commandUnknown
        case CoveErrorName.serviceSwitchFailed.rawValue: .serviceSwitchFailed
        default: nil
        }
    }

    /// ABP wire §errors: absence of retryable on an RPC rejection means false. Losing a reply
    /// is different: the hub may already know the input, so keep its ID for reconciliation.
    static func finalRejection(_ error: any Error) -> Bool {
        rpcError(error)?.isRetryable == false
    }

    /// What went wrong with a turn, or with a message that never arrived (`request` names which), as the hub reports it;
    /// nil when it gave no reason.
    static func reported(_ reason: String?, request: String?) -> String? {
        let exited = reason == "the agent exited"
        // An agent exit can reject a message before it reaches any turn.
        if let request, request.hasPrefix("input:"), request.count == "input:".count + 64,
            request.dropFirst("input:".count).allSatisfy(\.isHexDigit), reason == nil || exited
        {
            return NSLocalizedString("Couldn't send", comment: "Notification")
        }
        return exited
            ? NSLocalizedString("Couldn't continue: the process quit unexpectedly", comment: "Notification") : reason
    }

    static func rpcError(_ error: any Error) -> CoveRPCError? {
        switch error {
        case CoveCallError.rpc(let rpc): rpc
        case let rpc as CoveRPCError: rpc
        default: nil
        }
    }

    @MainActor
    static func home(_ error: any Error, domain: DomainModel?, device: String) -> Self? {
        guard let rpc = rpcError(error) else { return nil }
        let id = rpc.data?.device ?? device
        let name = domain?.devices[id]?.name ?? id
        if rpc.matches(.capabilityMissing) {
            return Self(action: .updateNode(name), reason: nil, details: details(of: error))
        }
        if rpc.matches(.topicHomeFailed) {
            let code = rpc.data?.reason ?? ""
            let detail = [details(of: error), code].filter { !$0.isEmpty }.joined(separator: "\n")
            return Self(action: .homeFailure(code: TopicHomeReason(rawValue: code)), reason: nil, details: detail)
        }
        if rpc.matches(.hostUnreachable) {
            return Self(action: .create, reason: .deviceOffline(machine: name), details: details(of: error))
        }
        return nil
    }

    /// A failure and any checkout that survived the same create request.
    static func creating(error: any Error, machine: String) -> (failure: Self, kept: Worktree?) {
        let details = details(of: error)
        let kind = SessionWorkspaceService.classifyError(error)
        let failure: Self
        switch kind {
        case .worktreeCreatedSessionFailed:
            return (Self(action: .keptWorktree, reason: nil, details: details), rpcError(error)?.data?.worktree)
        case .launchFailed: failure = Self(action: .startAgent, reason: nil, details: details)
        case .agentUnavailable:
            failure = Self(action: .startAgent, reason: .agentUnavailableHere, details: details)
        case .branchExists: failure = Self(action: .createBranch, reason: .branchExists, details: details)
        case .nameTaken: failure = Self(action: .checkOut, reason: .folderExists, details: details)
        case .gitFailed: failure = Self(action: .changeWorktree, reason: .gitFailed, details: details)
        default:
            if rpcError(error)?.matches(.fileExists) == true {
                failure = Self(action: .checkOut, reason: .folderExists, details: details)
            } else {
                failure = Self(action: .create, reason: reason(for: kind, machine: machine), details: details)
            }
        }
        return (failure, nil)
    }

    /// Saving an automation, or changing one that is there.
    static func automation(_ action: Action, _ error: any Error) -> Self {
        let reason: Reason? =
            switch rpcError(error)?.name {
            case CoveErrorName.conflict.rawValue: .changedElsewhere
            case CoveErrorName.invalidRule.rawValue: .timeOver
            case CoveErrorName.onceDone.rawValue: .timePassed
            case CoveErrorName.noMatchingEvent.rawValue: .noMatchingEvent
            case CoveErrorName.runStarted.rawValue: .runStarted
            default: nil
            }
        guard let reason else { return Self(action: action, error: error, machine: "") }
        return Self(action: action, reason: reason, details: details(of: error))
    }

    /// The sentence on screen (no full stop, no error code).
    public var sentence: String {
        guard let reason else { return Self.actionText(action) }
        if action == .openFolder && reason == .gone {
            return NSLocalizedString("Couldn't open the folder: it doesn't exist", comment: "")
        }
        if action == .importProject && reason == .folderExists {
            return NSLocalizedString(
                "Couldn't create the project: a file or folder with that name already exists", comment: "")
        }
        switch reason {
        case .unknownSubagent, .invalidTarget, .agentNotIdle, .unknownTask, .notStoppable, .stopInvalidTarget,
            .stopAllUnavailable,
            .switchRefused, .dialogGone, .commandInteractive, .commandUnknown, .unconfirmed, .recovering:
            return Self.reasonText(reason)
        default: break
        }
        return String(
            format: NSLocalizedString("%1$@: %2$@", comment: "An error: the action that failed, then why"),
            Self.actionText(action),
            Self.reasonText(reason)
        )
    }

    // MARK: - Mapping

    static func reason(for kind: CoveActionErrorKind, machine: String) -> Reason? {
        switch kind {
        case .notConnected, .disconnected, .timedOut: .hubNoReply
        case .hostUnreachable: .deviceOffline(machine: machine)
        case .configurationBusy: .agentBusy
        case .cardUnconfirmed: .dialogGone
        case .notFound: .gone
        case .forbidden, .pathDenied: .forbidden
        case .unreadableResponse: .unreadableReply
        default: nil
        }
    }

    /// Error name and code, then the original words, for the “Details” block.
    static func details(of error: any Error) -> String {
        switch error {
        case let call as CoveCallError:
            switch call {
            case .rpc(let rpc): return rpcDetails(rpc)
            case .notConnected: return "not_connected"
            case .disconnected: return "disconnected"
            case .timedOut: return "timed_out"
            case .encodingFailed(let text): return "encoding_failed\n\(text)"
            case .decodingFailed(let text): return "decoding_failed\n\(text)"
            }
        case let rpc as CoveRPCError:
            return rpcDetails(rpc)
        default:
            return String(describing: error)
        }
    }

    private static func rpcDetails(_ rpc: CoveRPCError) -> String {
        let head = [rpc.name, String(rpc.code)].compactMap { $0 }.joined(separator: " · ")
        return rpc.message.isEmpty ? head : "\(head)\n\(rpc.message)"
    }

    private static func actionText(_ action: Action) -> String {
        switch action {
        case .open: NSLocalizedString("Couldn't open the session", comment: "")
        case .refresh: NSLocalizedString("Couldn't refresh the conversation", comment: "")
        case .send: NSLocalizedString("Couldn't send", comment: "")
        case .resumeQueue: NSLocalizedString("Couldn't resume the queue", comment: "")
        case .steer: NSLocalizedString("Couldn't send it now", comment: "")
        case .withdraw: NSLocalizedString("Couldn't withdraw the message", comment: "")
        case .stopBackground: NSLocalizedString("Couldn't stop", comment: "")
        case .readBackground: NSLocalizedString("Couldn't load the details", comment: "")
        case .interrupt: NSLocalizedString("Couldn't interrupt", comment: "")
        case .changeSetting: NSLocalizedString("Couldn't change the setting", comment: "")
        case .answer: NSLocalizedString("Couldn't send the answer", comment: "")
        case .rename: NSLocalizedString("Couldn't rename", comment: "")
        case .close: NSLocalizedString("Couldn't close the session", comment: "")
        case .resume: NSLocalizedString("Couldn't resume the session", comment: "")
        case .rewind: NSLocalizedString("Couldn't rewind", comment: "")
        case .fork: NSLocalizedString("Couldn't fork", comment: "")
        case .attach: NSLocalizedString("Couldn't attach the file", comment: "")
        case .continueSession: NSLocalizedString("Couldn't continue", comment: "")
        case .create: NSLocalizedString("Couldn't start the session", comment: "")
        case .startAgent: NSLocalizedString("Couldn't start the agent", comment: "")
        case .createBranch: NSLocalizedString("Couldn't create the branch", comment: "")
        case .checkOut: NSLocalizedString("Couldn't check out", comment: "")
        case .changeWorktree: NSLocalizedString("Couldn't change the worktree", comment: "")
        case .keptWorktree:
            NSLocalizedString("The new worktree was created, but the session failed to start", comment: "")
        case .importProject: NSLocalizedString("Couldn't import the project", comment: "")
        case .openFolder: NSLocalizedString("Couldn't open the folder", comment: "")
        case .loadBranches: NSLocalizedString("Couldn't load the branches", comment: "")
        case .addNode: NSLocalizedString("Couldn't add the node", comment: "")
        case .removeNode: NSLocalizedString("Couldn't remove the node", comment: "")
        case .updateDevices: NSLocalizedString("Couldn't update devices", comment: "")
        case .setUpAgent(.install): NSLocalizedString("Install failed", comment: "")
        case .setUpAgent(.update): NSLocalizedString("Update failed", comment: "")
        case .setUpAgent(.login): NSLocalizedString("Sign-in failed", comment: "")
        case .saveAutomation: NSLocalizedString("Couldn’t save", comment: "")
        case .changeAutomation, .changeTopic: NSLocalizedString("Couldn’t complete the action", comment: "")
        case .homeFailure(let code): homeFailureText(code)
        case .updateNode(let name):
            String(format: NSLocalizedString("Update Cove on “%@” first", comment: ""), name)
        case .replaced: NSLocalizedString("The main session was replaced on another device", comment: "")
        case .replacedKept:
            NSLocalizedString(
                "The main session was replaced on another device. The session just opened stays in the topic",
                comment: "")
        }
    }

    /// The node returns a stable reason or a filesystem error code. Keep codes in Details.
    private static func homeFailureText(_ code: TopicHomeReason?) -> String {
        guard let code else { return NSLocalizedString("Couldn’t prepare the main repository", comment: "") }
        let why: String
        switch code {
        case .eACCES, .ePERM: why = reasonText(.forbidden)
        case .alreadyExists, .eEXIST: why = reasonText(.folderExists)
        case .gitInit, .gitCommit: why = reasonText(.gitFailed)
        case .invalidReply: why = reasonText(.unreadableReply)
        case .missingHome, .eNOENT: why = NSLocalizedString("Folder not found", comment: "").localizedLowercase
        case .eNOSPC, .eDQUOT: why = NSLocalizedString("there isn’t enough disk space", comment: "")
        case .sourceChanged: why = NSLocalizedString("files changed during the copy", comment: "")
        case .verificationFailed, .invalidOffset:
            why = NSLocalizedString("the copy doesn’t match the original", comment: "")
        case .registerFailed: why = NSLocalizedString("the folder couldn’t be registered", comment: "")
        case .interruptFailed, .stillRunning:
            why = NSLocalizedString("the previous main session is still running", comment: "")
        case .invalidPath, .unsupportedEntry, .unsafeDirectory:
            why = NSLocalizedString("the folder contains a path that can’t be copied safely", comment: "")
        case .ioError, .shortRead, .shortWrite, .eIO, .eROFS:
            why = NSLocalizedString("the device couldn’t read or write the files", comment: "")
        case .missingSummary: why = NSLocalizedString("the previous main session’s status is unknown", comment: "")
        case .eBUSY: why = NSLocalizedString("a file or folder is in use", comment: "")
        case .eNAMETOOLONG: why = NSLocalizedString("a file name or path is too long", comment: "")
        case .eMFILE: why = NSLocalizedString("too many files are open", comment: "")
        case .eLOOP: why = NSLocalizedString("the path follows too many symbolic links", comment: "")
        case .eNOTDIR: why = NSLocalizedString("part of the path isn’t a folder", comment: "")
        case .eNOTEMPTY: why = NSLocalizedString("the destination folder isn’t empty", comment: "")
        case .eXDEV: why = NSLocalizedString("the files can’t be moved across volumes", comment: "")
        }
        return String(format: NSLocalizedString("Couldn’t prepare the main repository: %@", comment: ""), why)
    }

    private static func switchCause(_ cause: ServiceSwitchReason?) -> String {
        switch cause {
        case .serviceRemoved, .notFound:
            NSLocalizedString("The model was removed", comment: "")
        case .hostUnreachable:
            NSLocalizedString("The device is offline", comment: "")
        case .agentUnavailable:
            NSLocalizedString("The agent is unavailable", comment: "")
        case .exitUnconfirmed:
            NSLocalizedString("Couldn’t confirm the agent stopped", comment: "")
        case .launchFailed:
            NSLocalizedString("The agent couldn’t start", comment: "")
        case .notResumable, .alreadyLive, .serviceNotForAgent, .invalidParams, .internal, nil:
            NSLocalizedString("The agent couldn’t resume the session", comment: "")
        }
    }

    private static func reasonText(_ reason: Reason) -> String {
        switch reason {
        case .unconfirmed(let agent):
            String(format: NSLocalizedString("Couldn't confirm %@ received it", comment: "An agent name"), agent)
        case .hubNoReply: NSLocalizedString("the hub didn't respond", comment: "")
        case .deviceOffline(let machine):
            String(format: NSLocalizedString("%@ is offline", comment: "A device name"), machine)
        case .attachmentExpired: NSLocalizedString("the attachment has expired", comment: "")
        case .commandInteractive: NSLocalizedString("Couldn't run the command: it needs the terminal", comment: "")
        case .commandUnknown: NSLocalizedString("Couldn't run the command: the agent doesn't know it", comment: "")
        case .recovering: NSLocalizedString("Cove is restoring this session. Try again later", comment: "")
        case .queueFull: NSLocalizedString("the queue is full", comment: "")
        case .switchRefused(let target, let previous, let cause):
            if let previous {
                String(
                    format: NSLocalizedString("Couldn’t switch to %1$@. %2$@. Reverted to %3$@.", comment: ""),
                    target, switchCause(cause), previous)
            } else {
                String(
                    format: NSLocalizedString("Couldn’t switch to %1$@. %2$@.", comment: ""),
                    target, switchCause(cause))
            }
        case .serviceSwitchFailed: NSLocalizedString("the model provider could not be switched", comment: "")
        case .unknownSubagent: NSLocalizedString("Couldn't send: this agent is no longer in the session", comment: "")
        case .invalidTarget: NSLocalizedString("Couldn't send: can't tell which agent this is", comment: "")
        case .agentNotIdle: NSLocalizedString("Couldn't send: this agent is running", comment: "")
        case .unknownTask: NSLocalizedString("Couldn't stop: it's no longer in the background list", comment: "")
        case .notStoppable: NSLocalizedString("Couldn't stop: it has ended or can't be stopped on its own", comment: "")
        case .stopInvalidTarget: NSLocalizedString("Couldn't stop: can't tell which item this is", comment: "")
        case .stopAllUnavailable: NSLocalizedString("Couldn't stop all: the agent doesn't support it", comment: "")
        case .agentBusy: NSLocalizedString("the agent is working", comment: "")
        case .dialogGone: NSLocalizedString("Answer not sent: the screen has changed", comment: "")
        case .gone: NSLocalizedString("it's no longer there", comment: "")
        case .forbidden: NSLocalizedString("you don't have access", comment: "")
        case .unreadableReply: NSLocalizedString("the hub's reply couldn't be read", comment: "")
        case .tooManyAttachments(let max):
            String(format: NSLocalizedString("a message holds at most %lld files", comment: ""), max)
        case .attachmentsUnsupported: NSLocalizedString("this agent doesn't take files", comment: "")
        case .agentUnavailableHere: NSLocalizedString("it isn't available on this device", comment: "")
        case .branchExists: NSLocalizedString("a branch with that name already exists", comment: "")
        case .folderExists: NSLocalizedString("the folder already exists", comment: "")
        case .gitFailed: NSLocalizedString("git failed", comment: "")
        case .changedElsewhere: NSLocalizedString("it was changed elsewhere", comment: "")
        case .timeOver: NSLocalizedString("this time won’t come", comment: "")
        case .timePassed: NSLocalizedString("its time has passed", comment: "")
        case .noMatchingEvent: NSLocalizedString("No matching event", comment: "Automation")
        case .runStarted: NSLocalizedString("the run has started", comment: "")
        }
    }
}
