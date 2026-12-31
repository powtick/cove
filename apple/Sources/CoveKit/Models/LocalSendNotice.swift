import Foundation

/// A local system notification posted by the sending device when a message definitively fails before reaching the hub.
public struct LocalSendNotice: Equatable, Sendable {
    public let id: String
    public let domainID: String
    public let sessionID: String
    public let title: String
    public let device: String
    public let agent: String?
    public let body: String
    public let sound: Bool

    public init(
        id: String,
        domainID: String,
        sessionID: String,
        title: String,
        device: String,
        agent: String?,
        body: String,
        sound: Bool
    ) {
        self.id = id
        self.domainID = domainID
        self.sessionID = sessionID
        self.title = title
        self.device = device
        self.agent = agent
        self.body = body
        self.sound = sound
    }

    public var formattedTitle: String {
        if title.isEmpty || device.isEmpty {
            return title.isEmpty ? device : title
        }
        return String(format: NSLocalizedString("%@ · %@", comment: "Notification"), title, device)
    }

    public static func identifier(domainID: String, inputID: String) -> String {
        "cove-local-send-\(domainID)-\(inputID)"
    }

    /// True only when this client locally confirmed the message was rejected before bridge acceptance.
    /// Uncertain transport outcomes (`timedOut`, `disconnected`, `notConnected`, `unreadableResponse`) stay false.
    public static func isConfirmedLocalFailure(error: any Error) -> Bool {
        if SessionFailure.finalRejection(error) { return true }
        return SessionWorkspaceService.classifyError(error) == .hostUnreachable
    }

    /// True for composer blocks that reject a send immediately without queuing through a hub silent period.
    public static func isConfirmedLocalFailure(block: ComposerBlock) -> Bool {
        switch block {
        case .deviceOffline, .appOutdated, .hubOutdated: return true
        case .hubUnreachable: return false
        }
    }
}

extension AppCoordinator {
    /// Updates foreground activity; returning to foreground withdraws local send-failure notices for the active session.
    public func setAppActive(_ active: Bool) {
        isAppActive = active
        if !active {
            for runtime in runtimes.values { Task { await runtime.client.setForeground(false) } }
        }
        presence.appChanged()
        if active, let current = appStore.activeSessionID {
            withdrawLocalSendNotices(for: current)
        }
    }

    /// Posts a deduplicated local send-failure notification when away from `scopedID` and error alerts are enabled.
    /// Body carries only the localized failure reason, never the user's prompt text.
    public func notifyLocalSendFailure(
        for scopedID: ScopedSessionID,
        inputID: String,
        title: String,
        device: String,
        agent: String?,
        body: String
    ) {
        // Viewing this session in the foreground: inline under the bubble is sufficient.
        guard !(isAppActive && appStore.activeSessionID == scopedID) else { return }
        let prefs = notifyPrefsByDomain[scopedID.domainID]
        guard prefs?.error ?? true else { return }
        let id = LocalSendNotice.identifier(domainID: scopedID.domainID, inputID: inputID)
        var existing = activeLocalSendNotices[scopedID] ?? []
        guard existing.insert(id).inserted else { return }
        activeLocalSendNotices[scopedID] = existing
        let notice = LocalSendNotice(
            id: id,
            domainID: scopedID.domainID,
            sessionID: scopedID.sessionID,
            title: title,
            device: device,
            agent: agent,
            body: body,
            sound: prefs?.sound ?? true
        )
        onLocalSendNotice?(notice)
    }

    /// Withdraws one input's local send-failure notification (after resend, delete, or delivery).
    public func withdrawLocalSendNotice(for scopedID: ScopedSessionID, inputID: String) {
        let id = LocalSendNotice.identifier(domainID: scopedID.domainID, inputID: inputID)
        guard var existing = activeLocalSendNotices[scopedID], existing.remove(id) != nil else { return }
        if existing.isEmpty {
            activeLocalSendNotices.removeValue(forKey: scopedID)
        } else {
            activeLocalSendNotices[scopedID] = existing
        }
        onWithdrawLocalSendNotices?([id])
    }

    /// Withdraws all local send-failure notifications for `scopedID` once the user views it.
    public func withdrawLocalSendNotices(for scopedID: ScopedSessionID) {
        guard let ids = activeLocalSendNotices.removeValue(forKey: scopedID), !ids.isEmpty else { return }
        onWithdrawLocalSendNotices?(Array(ids))
    }

    /// Withdraws all local send-failure notifications belonging to `domainID`.
    public func withdrawLocalSendNotices(forDomain domainID: String) {
        let keys = activeLocalSendNotices.keys.filter { $0.domainID == domainID }
        var removed: [String] = []
        for key in keys {
            if let ids = activeLocalSendNotices.removeValue(forKey: key) {
                removed.append(contentsOf: ids)
            }
        }
        if !removed.isEmpty {
            onWithdrawLocalSendNotices?(removed)
        }
    }
}
