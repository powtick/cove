#if canImport(CryptoKit)
    import AgentBridgeKit
    import Foundation

    public enum NotificationDisplay: Equatable, Sendable {
        case show(title: String, body: String, agent: String? = nil)
        case remove

        init?(kind: PushKind, content: PushBody, request: String? = nil) {
            // Background tasks and subagents never produce standalone failure notifications.
            if kind == .error && content.background != nil { return nil }
            // The hub may have omitted one or both title components to fit the APNs payload.
            let title =
                content.title.isEmpty || content.device.isEmpty
                ? (content.title.isEmpty ? content.device : content.title)
                : String(format: NSLocalizedString("%@ · %@", comment: "Notification"), content.title, content.device)
            if let task = content.task {
                let said = content.preview.flatMap { $0.isEmpty ? nil : $0 }
                self = .show(
                    title: title, body: said ?? AutomationText.notification(kind, reason: task.reason),
                    agent: content.agent)
                return
            }
            self = .show(
                title: title, body: content.notificationBody(kind, hasTitle: !title.isEmpty, request: request),
                agent: content.agent)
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
            return NotificationDisplay(kind: message.kind, content: body, request: message.request)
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
        fileprivate func notificationBody(_ kind: PushKind, hasTitle: Bool, request: String?) -> String {
            let summary = preview.flatMap { $0.isEmpty ? nil : $0 }
            switch kind {
            case .done:
                // The hub has already selected the first sentence, including its punctuation.
                return summary ?? NSLocalizedString("COVE_PUSH_DONE", comment: "Notification")
            case .error:
                if let request, request.hasPrefix("input:"), request.count == "input:".count + 64,
                    request.dropFirst("input:".count).allSatisfy(\.isHexDigit),
                    summary == nil || summary == "the agent exited"
                {
                    return NSLocalizedString("Couldn't send", comment: "Notification")
                }
                if let summary {
                    if summary == "the agent exited" {
                        return NSLocalizedString(
                            "Couldn't continue: the process quit unexpectedly", comment: "Notification")
                    }
                    return summary
                }
                return hasTitle
                    ? NSLocalizedString("This turn failed", comment: "Notification")
                    : NSLocalizedString("COVE_PUSH_ERROR", comment: "Notification")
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
