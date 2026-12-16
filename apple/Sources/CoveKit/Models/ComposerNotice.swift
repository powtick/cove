import Foundation
import Observation

/// Why an open session cannot send right now (`design/states.md` §2). Said once, in the bottom area: the
/// composer folds into one line with the sentence, and comes back with the draft when the problem goes.
public enum ComposerBlock: Hashable, Sendable {
    case hubUnreachable
    case deviceOffline(machine: String)
    case appOutdated
    case hubOutdated

    /// Whether the strip carries “Retry” (states.md §2: not for an offline device or an outdated app).
    public var canRetry: Bool {
        switch self {
        case .hubUnreachable, .hubOutdated: true
        case .deviceOffline, .appOutdated: false
        }
    }

    /// Whether the strip carries “Update App” when this build can open an update channel (states.md §2).
    public var canUpdateApp: Bool {
        self == .appOutdated
    }
}

/// A block and the moment the bottom area may say it.
public struct ComposerNotice: Hashable, Sendable {
    public let block: ComposerBlock
    public let showsAt: Date

    public init(block: ComposerBlock, showsAt: Date) {
        self.block = block
        self.showsAt = showsAt
    }

    @MainActor
    static func make(domain: DomainModel, deviceID: String, deviceOnline: Bool, machine: String) -> Self? {
        guard
            let block = ConnectionNoticeRules.block(
                connection: domain.connectionState, deviceOnline: deviceOnline, machine: machine)
        else { return nil }
        let since: Date?
        if case .deviceOffline = block {
            since = domain.deviceOfflineSince[deviceID]
        } else {
            since = domain.unreachableSince
        }
        return Self(
            block: block,
            showsAt: ConnectionNoticeRules.showsAt(
                block, since: since ?? .distantPast, hubRestarting: domain.hubAnnouncedRestart))
    }
}

/// A notice that went away during its grace period must never replace the composer.
@MainActor
@Observable
final class ComposerNoticeGate {
    private var checkedAt = Date.distantPast

    func visible(_ notice: ComposerNotice?) -> ComposerBlock? {
        guard let notice, notice.showsAt <= checkedAt else { return nil }
        return notice.block
    }

    @discardableResult
    func wait(for notice: ComposerNotice?, now: () -> Date, current: () -> ComposerNotice?) async -> ComposerBlock? {
        guard let notice else { return nil }
        let delay = notice.showsAt.timeIntervalSince(now())
        if delay > 0 { try? await Task.sleep(for: .seconds(delay)) }
        guard !Task.isCancelled, current() == notice else { return nil }
        checkedAt = now()
        return visible(notice)
    }
}

/// When a connection problem is drawn (states.md §2“Delay”): a blip shorter than `show` is never drawn; losing
/// the hub first waits out `grace` (`graceRestart` when the hub said it is restarting), while the conversation
/// carries on as usual.
public enum ConnectionNoticeRules {
    /// tokens `delay.show`, `delay.grace`, `delay.grace-restart`, in seconds.
    public static let show: TimeInterval = 1.5
    public static let grace: TimeInterval = 8
    public static let graceRestart: TimeInterval = 30

    /// What blocks sending, the widest problem first: the domain, then the hub, then the session's device.
    public static func block(
        connection: DomainConnectionState,
        deviceOnline: Bool,
        machine: String
    ) -> ComposerBlock? {
        switch connection {
        case .clientOutdated: return .appOutdated
        case .hubOutdated: return .hubOutdated
        case .disconnected, .connecting, .handshaking, .reconnecting, .credentialRevoked: return .hubUnreachable
        case .connected: return deviceOnline ? nil : .deviceOffline(machine: machine)
        }
    }

    /// The moment the strip may appear for a problem that began at `since`.
    public static func showsAt(_ block: ComposerBlock, since: Date, hubRestarting: Bool) -> Date {
        switch block {
        case .hubUnreachable: since.addingTimeInterval(hubRestarting ? graceRestart : grace)
        case .deviceOffline, .appOutdated, .hubOutdated: since.addingTimeInterval(show)
        }
    }
}
