import Foundation

extension DomainModel {
    /// Whether this domain is unavailable due to a version gate, revoked pairing or an unreadable credential (suppresses error dots).
    public var isUnavailable: Bool {
        if credentialUnreadable { return true }
        switch connectionState {
        case .clientOutdated, .hubOutdated, .credentialRevoked:
            return true
        case .disconnected, .connecting, .handshaking, .connected, .reconnecting:
            return false
        }
    }

    /// Actionable connection or version status notice for banners and settings rows.
    ///
    /// A revoked pairing is not a notice: the domain is removed from this device.
    public var domainNotice: DomainNoticeKind? {
        if credentialUnreadable { return .credentialUnreadable }
        switch connectionState {
        case .connected, .connecting, .handshaking, .credentialRevoked:
            return nil
        case .disconnected, .reconnecting:
            return .unreachable
        case .clientOutdated(let minVersion):
            return .clientOutdated(minVersion: minVersion)
        case .hubOutdated:
            return .hubOutdated
        }
    }
}
