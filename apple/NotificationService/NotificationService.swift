import CoveKit
import Foundation
import UserNotifications

final class NotificationService: UNNotificationServiceExtension {
    private let lock = NSLock()
    private var fallback: (() -> Void)?

    override func didReceive(
        _ request: UNNotificationRequest, withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
    ) {
        let original = request.content
        lock.withLock { fallback = { contentHandler(original) } }
        guard let data = PushMessage.envelope(original.userInfo),
            let message = try? JSONDecoder().decode(PushMessage.self, from: data),
            let display = message.serviceDisplay(),
            let content = original.mutableCopy() as? UNMutableNotificationContent,
            display.apply(to: content, session: message.session)
        else {
            takeFallback()?()
            return
        }
        if takeFallback() != nil { contentHandler(content) }
    }

    override func serviceExtensionTimeWillExpire() {
        takeFallback()?()
    }

    /// Normal delivery and expiration race to complete the same request. Never call out under the lock.
    private func takeFallback() -> (() -> Void)? {
        lock.withLock {
            defer { fallback = nil }
            return fallback
        }
    }
}
