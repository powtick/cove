import AgentBridgeKit
import Foundation

/// What the connection means for the open session (`design/states.md` §2): when the bottom area says it cannot
/// send, and what happens to messages written while the hub was briefly away.
extension SessionDetailModel {
    public var canRetrySubscription: Bool {
        !isSubscribing && failure?.action == (hasSubscribed ? .refresh : .open)
    }

    public func retrySubscription() async {
        guard canRetrySubscription else { return }
        if hasSubscribed {
            await resync(after: nil)
        } else {
            await subscribe()
        }
    }

    /// Keep the open page registered. The snapshot's sessionChanged or the replay's synced publishes it.
    func resync(after: Cursor?) async {
        if failure?.action == .refresh { failure = nil }
        do {
            try await client.resyncDetail(sessionID: sessionID, after: after)
        } catch {
            refreshFailed(error)
        }
    }

    func refreshFailed(_ error: any Error) {
        guard hasSubscribed, let call = error as? CoveCallError, case .rpc = call, !call.isConnectionLoss else {
            return
        }
        failure = SessionFailure(action: .refresh, error: call, machine: header.deviceName)
    }

    // MARK: Connection Notice

    /// What keeps this session from sending, and when the bottom area may say so (states.md §2); nil when it
    /// can send or is closed (a closed session has its own bottom line).
    public var composerNotice: ComposerNotice? {
        guard !header.isArchived else { return nil }
        return ComposerNotice.make(
            domain: domainModel, deviceID: header.deviceID, deviceOnline: header.deviceOnline,
            machine: header.deviceName)
    }

    public var visibleComposerBlock: ComposerBlock? { noticeGate.visible(composerNotice) }

    public func waitOutComposerNotice() async {
        let block = await noticeGate.wait(for: composerNotice, now: domainModel.now) { composerNotice }
        if block == .hubUnreachable { await silentPeriodEnded() }
    }

    // MARK: Messages Held Through the Silent Period

    /// What a change of connection means for messages held through the hub's silent period.
    func connectionChanged(to state: DomainConnectionState) {
        guard !heldMessages.isEmpty || localQueue.contains(where: \.deferred) else { return }
        switch state {
        case .connected:
            // Not awaited here: this event arrives on the connection's own read path, which the replies wait on.
            Task { await deliverHeldMessages() }
        case .clientOutdated, .hubOutdated:
            // No reconnect brings these back, so the held messages did not go out, now rather than when the
            // silent period would have ended; same words as a message sent while the version blocks it.
            giveUpHeldMessages(SessionFailure(action: .send, reason: nil))
        case .credentialRevoked:
            giveUpHeldMessages(hubAwayFailure)
        case .disconnected, .connecting, .handshaking, .reconnecting:
            settleLastTry(after: state)
        }
    }

    /// Sends what was held during the hub's silent period, oldest first, once the hub is back (states.md §2).
    public func deliverHeldMessages() async {
        heldLastTry = false
        guard !isSending else { return }
        while !awaitingResend && header.canSendPrompt {
            let held: HeldMessage
            if !heldMessages.isEmpty {
                held = heldMessages.removeFirst()
            } else if let index = localQueue.firstIndex(where: \.deferred) {
                localQueue[index].deferred = false
                held = localQueue[index]
            } else {
                return
            }
            await deliver(held.bubble, request: held.request, originalAttachments: held.originalAttachments)
        }
    }

    /// When the silent period runs out the reconnect backoff may be waiting out a long step
    /// while the hub is already back, so try once more right away (as“Retry”does); that attempt decides whether
    /// they go or did not go out.
    public func silentPeriodEnded() async {
        switch domainModel.connectionState {
        case .connected:
            return
        case .connecting, .handshaking:
            heldLastTry = true
        case .reconnecting where !domainModel.credentialUnreadable:
            heldLastTry = true
            await client.start()
        default:
            giveUpHeldMessages(hubAwayFailure)
        }
    }

    /// The last try after the silent period ended somewhere other than connected: what was held did not go out.
    private func settleLastTry(after state: DomainConnectionState) {
        guard heldLastTry else { return }
        switch state {
        case .connecting, .handshaking:
            return
        default:
            giveUpHeldMessages(hubAwayFailure)
        }
    }

    /// What was held did not go out (states.md §1, §2).
    private func giveUpHeldMessages(_ failure: SessionFailure) {
        heldLastTry = false
        let held = heldMessages
        heldMessages.removeAll()
        for message in held {
            markUnsent(
                message.bubble, retry: message.request, failure: failure,
                originalAttachments: message.originalAttachments, confirmedLocalFailure: true)
        }
    }

    private var hubAwayFailure: SessionFailure {
        SessionFailure(action: .send, error: CoveCallError.notConnected, machine: header.deviceName)
    }
}
