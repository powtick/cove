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
            guard case .show(let title, let body, let agent, let automation) = self else { return false }
            content.title = title
            content.body = body
            content.threadIdentifier = session
            content.attachments = Self.attachment(agent: agent, automation: automation).map { [$0] } ?? []
            return true
        }

        /// System attachments are rendered offline, with the same tile proportions as the inbox.
        private static func automationImage(badge: String?) -> UIImage? {
            guard
                let symbol = UIImage(systemName: "bolt")?.withTintColor(.secondaryLabel, renderingMode: .alwaysOriginal)
            else { return nil }
            let side: CGFloat = 40
            let length: CGFloat = 20
            let badgeImage = badge.flatMap { UIImage(named: "badge-" + $0) }
            let size = badgeImage == nil ? length : length / 1.14
            let tile = CGRect(x: (side - length) / 2, y: side - length, width: size, height: size)
            return UIGraphicsImageRenderer(size: CGSize(width: side, height: side)).image { _ in
                let path = UIBezierPath(roundedRect: tile, cornerRadius: size / 4)
                UIColor.secondarySystemGroupedBackground.setFill()
                path.fill()
                UIColor.separator.setStroke()
                path.lineWidth = 0.5
                path.stroke()
                let ratio = size * 0.64 / max(symbol.size.width, symbol.size.height)
                let w = symbol.size.width * ratio
                let h = symbol.size.height * ratio
                symbol.draw(in: CGRect(x: tile.midX - w / 2, y: tile.midY - h / 2, width: w, height: h))
                badgeImage?.draw(
                    in: CGRect(
                        x: tile.minX + size * 0.68, y: tile.minY + size * 0.68, width: size * 0.46, height: size * 0.46)
                )
            }
        }

        private static func attachment(agent: String?, automation: Bool) -> UNNotificationAttachment? {
            let key = agent.flatMap { AgentMark.key(for: $0) }
            let image = automation ? automationImage(badge: key) : key.flatMap { UIImage(named: "push-" + $0) }
            guard let data = image?.pngData() else { return nil }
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
