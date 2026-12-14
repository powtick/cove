#if canImport(UIKit) && canImport(UserNotifications)
    import Foundation
    import UIKit
    import UserNotifications

    extension PushMessage {
        public static func envelope(_ info: [AnyHashable: Any]) -> Data? {
            guard let message = info["cove"] as? [String: Any] else { return nil }
            return try? JSONSerialization.data(withJSONObject: message)
        }
    }

    extension NotificationDisplay {
        /// Both targets ship the same asset catalog. No network access or user-provided paths.
        public func apply(to content: UNMutableNotificationContent, session: String) -> Bool {
            guard case .show(let title, let body, let agent) = self else { return false }
            content.title = title
            content.body = body
            content.threadIdentifier = session
            content.attachments = agent.flatMap(Self.attachment).map { [$0] } ?? []
            return true
        }

        private static func attachment(agent: String) -> UNNotificationAttachment? {
            guard let mark = AgentMark.key(for: agent), let image = UIImage(named: "push-" + mark),
                let data = image.pngData()
            else {
                return nil
            }
            // Notification Center moves each file into its own store, so concurrent deliveries need distinct URLs.
            let url = URL.temporaryDirectory.appendingPathComponent(UUID().uuidString).appendingPathExtension("png")
            do {
                try data.write(to: url)
                return try UNNotificationAttachment(identifier: "agent", url: url)
            } catch {
                try? FileManager.default.removeItem(at: url)
                return nil
            }
        }
    }
#endif
