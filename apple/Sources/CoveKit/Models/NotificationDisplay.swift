#if canImport(CryptoKit)
    import AgentBridgeKit
    import Foundation

    public enum NotificationDisplay: Equatable, Sendable {
        case show(title: String, body: String, agent: String? = nil)
        case remove

        init(kind: PushKind, content: PushBody) {
            // The hub may have omitted one or both title components to fit the APNs payload.
            let title =
                content.title.isEmpty || content.device.isEmpty
                ? (content.title.isEmpty ? content.device : content.title)
                : String(format: NSLocalizedString("%@ · %@", comment: "Notification"), content.title, content.device)
            self = .show(title: title, body: content.notificationBody(kind), agent: content.agent)
        }
    }

    extension AppCoordinator {
        /// Delivery must never select a domain, open a session or respond to a request.
        public func notificationDisplay(for message: PushMessage, foreground: Bool) async -> NotificationDisplay? {
            if message.action == .withdrawn {
                return await domainStore.acceptsWithdrawal(message) ? .remove : nil
            }
            guard let body = try? await domainStore.openPush(message), !Task.isCancelled else { return nil }
            if foreground,
                appStore.activeSessionID == ScopedSessionID(domainID: message.domain, sessionID: message.session)
            {
                return message.action == .updated ? .remove : nil
            }
            return NotificationDisplay(kind: message.kind, content: body)
        }
    }

    extension PushMessage {
        /// The system request identifier can differ from the hub collapse id.
        public func replaces(_ old: PushMessage) -> Bool {
            domain == old.domain && keyID == old.keyID && session == old.session && request == old.request
                && (old.id == id || old.id == previousID)
        }
    }

    extension PushBody {
        fileprivate func notificationBody(_ kind: PushKind) -> String {
            let summary = preview.flatMap { $0.isEmpty ? nil : $0 }
            switch kind {
            case .done:
                // The hub has already selected the first sentence, including its punctuation.
                return summary ?? NSLocalizedString("COVE_PUSH_DONE", comment: "Notification")
            case .error:
                guard let summary else { return NSLocalizedString("COVE_PUSH_ERROR", comment: "Notification") }
                return background == nil
                    ? summary : String(format: NSLocalizedString("“%@” failed", comment: "Notification"), summary)
            case .pending:
                let fallback = summary ?? NSLocalizedString("COVE_PUSH_PENDING", comment: "Notification")
                switch interactionKind?.normalized {
                case .permission:
                    return NSLocalizedString("Request to run a command", comment: "Notification")
                case .question:
                    guard let summary else { return fallback }
                    return String(format: NSLocalizedString("Question: %@", comment: "Notification"), summary)
                case .planApproval:
                    guard let summary else { return fallback }
                    return String(
                        format: NSLocalizedString("Plan approval requested: %@", comment: "Notification"), summary)
                case .dialog, .form:
                    guard let summary else {
                        return NSLocalizedString("Waiting at a screen", comment: "Notification")
                    }
                    return String(
                        format: NSLocalizedString("Confirmation requested: %@", comment: "Notification"), summary)
                default: return fallback
                }
            }
        }
    }
#endif
