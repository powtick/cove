import AgentBridgeKit
import Foundation

extension SessionDetailModel {
    /// A nested request moves to its nearest visible ancestor. Unattributed requests stay on the main page.
    public func card(in agent: String?, visibleAgent: String?) -> PendingInteractionCard? {
        guard header.isInteractive, visibleComposerBlock == nil,
            background.cardOwner(visibleAgent: visibleAgent) == agent
        else { return nil }
        return pendingCard
    }

    /// Reserve the row before returning to the composer. Only an accepted tap clears its draft.
    @discardableResult
    public func sendAgentMessage(to agent: String, text: String) -> Task<Void, Never>? {
        guard header.isInteractive,
            let request = background.send(agent: agent, text: text, key: UUIDv7.generate())
        else { return nil }
        return deliverAgentMessage(request)
    }

    @discardableResult
    public func retryAgentMessage(_ id: String) -> Task<Void, Never>? {
        guard header.isInteractive, let request = background.retryMessage(id) else { return nil }
        return deliverAgentMessage(request)
    }

    private func deliverAgentMessage(_ request: SessionAgentMessageParams) -> Task<Void, Never> {
        Task {
            guard let key = request.idempotencyKey else { return }
            do {
                let result: SessionAgentMessageResult = try await client.callABP(.sessionAgentMessage(request))
                background.acknowledge(key: key, result: result.state == .queued ? .queued : .delivered)
            } catch {
                let reason: SessionFailure.Reason? =
                    switch SessionFailure.rpcError(error)?.name {
                    case CoveErrorName.unknownSubagent.rawValue: .unknownSubagent
                    case CoveErrorName.invalidTarget.rawValue: .invalidTarget
                    case CoveErrorName.notIdle.rawValue: .agentNotIdle
                    default: nil
                    }
                let failure =
                    reason.map {
                        SessionFailure(action: .send, reason: $0, details: SessionFailure.details(of: error))
                    } ?? SessionFailure(action: .send, error: error, machine: header.deviceName)
                background.acknowledge(
                    key: key, result: .failed(failure),
                    canRetry: reason == nil && !SessionFailure.finalRejection(error))
            }
        }
    }

    public func stopBackground(_ id: String?) async {
        guard header.isInteractive, let request = background.stop(id, key: UUIDv7.generate()) else { return }
        do {
            try await client.callABPVoid(.sessionBackgroundStop(request))
            // Only session_updated can say which tasks stopped or finished on their own.
        } catch {
            let reason: SessionFailure.Reason? =
                switch SessionFailure.rpcError(error)?.name {
                case CoveErrorName.unknownTask.rawValue: .unknownTask
                case CoveErrorName.taskNotStoppable.rawValue: .notStoppable
                case CoveErrorName.invalidTarget.rawValue: .stopInvalidTarget
                case CoveErrorName.capabilityMissing.rawValue: .stopAllUnavailable
                default: nil
                }
            background.rejectStop(
                request,
                failure: .init(action: .stopBackground, reason: reason, details: SessionFailure.details(of: error)))
        }
    }
}
