import CoveKit
import SwiftUI

/// Actionable domain status banner for unreachable and outdated states (`design/modules.md` §5).
///
/// A revoked pairing is not shown here: the domain is removed from this device.
struct DomainNoticeBannerView: View {
    let domainName: String
    let notice: DomainNoticeKind
    let onRetry: () -> Void
    /// The Pair Again action: opens the paste field. Given only by screens that can present it.
    var onPairAgain: (() -> Void)? = nil

    var body: some View {
        HStack(spacing: CoveTheme.Space.s1) {
            StatusDotView(state: .offline, size: CoveTheme.Size.dotSmall)

            VStack(alignment: .leading, spacing: 0) {
                Text(titleText)
                    .font(CoveTheme.Typography.footnoteMedium)
                    .foregroundStyle(CoveTheme.Colors.text)
                    .lineLimit(2)
                if let subtitleText {
                    Text(subtitleText)
                        .font(CoveTheme.Typography.footnote)
                        .foregroundStyle(CoveTheme.Colors.text2)
                        .lineLimit(2)
                }
            }

            Spacer(minLength: CoveTheme.Space.s1)

            switch notice {
            case .unreachable, .hubOutdated:
                Button(action: onRetry) {
                    Text("Retry")
                        .font(CoveTheme.Typography.footnoteMedium)
                        .foregroundStyle(CoveTheme.Colors.text)
                        .padding(.horizontal, CoveTheme.Space.s1Half)
                        .frame(minHeight: CoveTheme.Size.send)
                        .background(CoveTheme.Colors.fill2, in: Capsule())
                }
                .buttonStyle(.plain)
            case .credentialUnreadable:
                if let onPairAgain {
                    Button(action: onPairAgain) {
                        Text("Pair Again")
                            .font(CoveTheme.Typography.footnoteMedium)
                            .foregroundStyle(CoveTheme.Colors.text)
                            .padding(.horizontal, CoveTheme.Space.s1Half)
                            .frame(minHeight: CoveTheme.Size.send)
                            .background(CoveTheme.Colors.fill2, in: Capsule())
                    }
                    .buttonStyle(.plain)
                }
            case .clientOutdated:
                EmptyView()
            }
        }
        .padding(.horizontal, CoveTheme.Space.s2)
        .padding(.vertical, CoveTheme.Space.s1)
        .background(CoveTheme.Colors.fill)
        .overlay(alignment: .bottom) {
            Rectangle().fill(CoveTheme.Colors.hair).frame(height: CoveTheme.Size.hairline)
        }
    }

    private var titleText: String {
        switch notice {
        case .unreachable:
            return String(localized: "Unable to reach the \(domainName) hub")
        case .clientOutdated:
            return String(localized: "\(domainName) requires an app update")
        case .hubOutdated:
            return String(localized: "\(domainName) hub needs an update")
        case .credentialUnreadable:
            return String(localized: "Cannot read the credential saved for \(domainName)")
        }
    }

    private var subtitleText: String? {
        switch notice {
        case .clientOutdated(let minVersion) where !minVersion.isEmpty:
            return String(localized: "Minimum app version: \(minVersion)")
        case .hubOutdated:
            return String(localized: "Run cove hub upgrade on the hub device.")
        default:
            return nil
        }
    }
}

/// Shared localized formatting helpers for device/settings errors, uptime, and platform glyphs.
enum CoveActionCopy {
    static func message(for kind: CoveActionErrorKind) -> String {
        kind.localizedMessage
    }

    static func uptime(seconds: Int) -> String {
        let parts = TimeFormatter.uptimeComponents(seconds: seconds)
        if parts.days > 0 {
            return String(localized: "Up \(parts.days)d \(parts.hours)h")
        }
        if parts.hours > 0 {
            return String(localized: "Up \(parts.hours)h \(parts.minutes)m")
        }
        return String(localized: "Up \(parts.minutes)m")
    }

    static func platformSymbol(for platform: Device.Platform) -> String {
        switch platform {
        case .macos: "desktopcomputer"
        case .linux: "server.rack"
        case .windows: "pc"
        case .ios: "iphone"
        case .ipados: "ipad"
        default: "desktopcomputer"
        }
    }
}
