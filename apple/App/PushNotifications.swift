import Combine
import CoveKit
import SwiftUI
import UIKit
import UserNotifications

/// Keep a cold-launch tap until the paired domains have been restored.
@MainActor
final class PushNotifications: NSObject, UIApplicationDelegate, ObservableObject, UNUserNotificationCenterDelegate {
    // Silent updates can arrive before the first window exists.
    lazy var coordinator = makeCoordinator()

    private func makeCoordinator() -> AppCoordinator {
        #if DEBUG
            if let fixture = DebugFixture.makeCoordinator() { return fixture }
        #endif
        let value = AppCoordinator.makeLive(localDeviceLabel: UIDevice.current.name)
        value.onLocalSendNotice = { notice in
            Task { try? await Self.deliverLocalSendNotice(notice) }
        }
        value.onWithdrawLocalSendNotices = { ids in
            let center = UNUserNotificationCenter.current()
            center.removeDeliveredNotifications(withIdentifiers: ids)
            center.removePendingNotificationRequests(withIdentifiers: ids)
        }
        return value
    }

    @Published private(set) var token: Data?
    @Published var opened: Data?
    @Published var openedLocalSession: ScopedSessionID?

    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        return true
    }

    func authorize() async {
        let center = UNUserNotificationCenter.current()
        let settings = await center.notificationSettings()
        if settings.authorizationStatus == .notDetermined {
            guard (try? await center.requestAuthorization(options: [.alert, .sound])) == true else { return }
        } else if settings.authorizationStatus == .denied {
            return
        }
        if !Task.isCancelled { UIApplication.shared.registerForRemoteNotifications() }
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        token = deviceToken
    }

    // UIKit may update the scene snapshot inline when the system completion runs.
    // The async delegate bridge can return on a cooperative thread even after a main-actor hop.
    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping @Sendable (UNNotificationPresentationOptions) -> Void
    ) {
        let request = notification.request
        let audible = request.content.sound != nil
        let remote = request.trigger is UNPushNotificationTrigger
        let passive = request.content.interruptionLevel == .passive
        let payload = remote ? PushMessage.envelope(request.content.userInfo) : nil
        Task { @MainActor in
            let options: UNNotificationPresentationOptions = audible ? [.banner, .list, .sound] : [.banner, .list]
            guard remote else {
                // The replacement is local. Never enqueue it a second time.
                completionHandler(passive ? [.list] : options)
                return
            }
            guard let payload, let message = try? JSONDecoder().decode(PushMessage.self, from: payload),
                message.action == .posted,
                let display = await coordinator.notificationDisplay(for: message, foreground: true)
            else {
                completionHandler([])
                return
            }
            // Use the same stable identifier for the local banner and subsequent silent replacements.
            do {
                try await Self.deliver(display, message: message, envelope: payload, audible: audible)
                completionHandler([])
            } catch {
                completionHandler(options)
            }
        }
    }

    func application(
        _ application: UIApplication, didReceiveRemoteNotification userInfo: [AnyHashable: Any]
    ) async -> UIBackgroundFetchResult {
        guard let data = PushMessage.envelope(userInfo),
            let message = try? JSONDecoder().decode(PushMessage.self, from: data), message.action != .posted,
            let display = await coordinator.notificationDisplay(
                for: message, foreground: application.applicationState == .active)
        else { return .noData }
        let center = UNUserNotificationCenter.current()
        let delivered = await center.deliveredNotifications()
        let matches = delivered.compactMap { item -> String? in
            guard let data = PushMessage.envelope(item.request.content.userInfo),
                let old = try? JSONDecoder().decode(PushMessage.self, from: data), message.replaces(old)
            else { return nil }
            return item.request.identifier
        }
        // Do not resurrect an alert the user has dismissed.
        guard !matches.isEmpty else { return .noData }
        if display == .remove {
            center.removeDeliveredNotifications(withIdentifiers: matches)
            return .newData
        }
        do {
            try await Self.deliver(display, message: message, envelope: data, audible: false)
            center.removeDeliveredNotifications(withIdentifiers: matches.filter { $0 != message.id })
            return .newData
        } catch {
            return .failed
        }
    }

    nonisolated private static func deliver(
        _ display: NotificationDisplay, message: PushMessage, envelope: Data, audible: Bool
    ) async throws {
        let content = UNMutableNotificationContent()
        guard display.apply(to: content, session: message.session) else { return }
        content.userInfo = ["cove": try JSONSerialization.jsonObject(with: envelope)]
        if audible { content.sound = .default }
        if message.action == .updated { content.interruptionLevel = .passive }
        let request = UNNotificationRequest(identifier: message.id, content: content, trigger: nil)
        try await UNUserNotificationCenter.current().add(request)
    }

    nonisolated private static func deliverLocalSendNotice(_ notice: LocalSendNotice) async throws {
        let content = UNMutableNotificationContent()
        let display = NotificationDisplay.show(title: notice.formattedTitle, body: notice.body, agent: notice.agent)
        guard display.apply(to: content, session: notice.sessionID) else { return }
        content.userInfo = ["cove_local": ["domain": notice.domainID, "session": notice.sessionID]]
        if notice.sound { content.sound = .default }
        let request = UNNotificationRequest(identifier: notice.id, content: content, trigger: nil)
        try await UNUserNotificationCenter.current().add(request)
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping @Sendable () -> Void
    ) {
        let userInfo = response.notification.request.content.userInfo
        let isDefault = response.actionIdentifier == UNNotificationDefaultActionIdentifier
        let payload = isDefault ? PushMessage.envelope(userInfo) : nil
        let localTarget: ScopedSessionID? =
            isDefault
            ? (userInfo["cove_local"] as? [String: String]).flatMap { info in
                guard let domain = info["domain"], let session = info["session"] else { return nil }
                return ScopedSessionID(domainID: domain, sessionID: session)
            } : nil
        Task { @MainActor in
            if let payload { opened = payload }
            if let localTarget { openedLocalSession = localTarget }
            completionHandler()
        }
    }
}

struct NotificationRouting: ViewModifier {
    @ObservedObject var notifications: PushNotifications
    let coordinator: AppCoordinator
    let open: (NotificationDestination) -> Void

    private struct Registration: Equatable {
        let domains: Set<String>
        let token: Data?
    }

    func body(content: Content) -> some View {
        let domains = coordinator.pushDomains
        let payload = coordinator.isBootstrapped ? notifications.opened : nil
        content
            .task(id: domains.isEmpty) {
                if !domains.isEmpty { await notifications.authorize() }
            }
            .task(id: Registration(domains: domains, token: notifications.token)) {
                guard let token = notifications.token else { return }
                #if DEBUG
                    let environment = PushRegisterParams.Environment.sandbox
                #else
                    let environment = PushRegisterParams.Environment.production
                #endif
                await coordinator.syncPushRegistrations(token: token, environment: environment)
            }
            .task(id: payload) {
                guard let payload else { return }
                let destination = await coordinator.openNotification(payload)
                guard !Task.isCancelled, payload == notifications.opened else { return }
                if let destination { open(destination) }
                notifications.opened = nil
            }
            .task(id: coordinator.isBootstrapped ? notifications.openedLocalSession : nil) {
                guard coordinator.isBootstrapped, let target = notifications.openedLocalSession else { return }
                if coordinator.appStore.selectedDomainID != target.domainID {
                    await coordinator.selectDomain(target.domainID)
                }
                guard !Task.isCancelled, target == notifications.openedLocalSession else { return }
                open(.session(target))
                notifications.openedLocalSession = nil
            }
    }
}
