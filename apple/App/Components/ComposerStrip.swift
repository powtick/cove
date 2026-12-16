import CoveKit
import SwiftUI

/// The composer folded into one line (states.md §2, `composer-line`): greyed, the sentence and, when it can,
/// “Retry” or “Update App”, both centred; the draft and attachments stay in the model, out of sight, until it
/// unfolds. A goal or queued messages stay above the line, inside the same block (`top`).
struct ComposerStrip<Top: View>: View {
    let text: String
    var actionTitle: LocalizedStringKey = "Retry"
    let onAction: (() -> Void)?
    /// The new-session page's offline device: a small spinner before the sentence (states.md §3's exception).
    var reconnecting = false
    @ViewBuilder let top: () -> Top

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            top()
            HStack(spacing: CoveTheme.Space.s1) {
                if reconnecting {
                    ReconnectSpinner()
                }
                Text(text)
                    .font(CoveTheme.Typography.body)
                    .foregroundStyle(CoveTheme.Colors.text3)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if let onAction {
                    Button(action: onAction) {
                        Text(actionTitle)
                            .font(CoveTheme.Typography.subheadlineMedium)
                            .foregroundStyle(CoveTheme.Colors.text)
                            .padding(.horizontal, CoveTheme.Space.s1Half)
                            .frame(minHeight: CoveTheme.Size.hit)
                    }
                    .buttonStyle(.covePill)
                }
            }
            .padding(.leading, CoveTheme.Space.s2)
            .padding(.trailing, CoveTheme.Space.tight)
            .frame(minHeight: CoveTheme.Size.composerLine)
        }
        .coveDock(cornerRadius: CoveTheme.Radius.composer)
        // motion: Error appearing
        .transition(.opacity)
    }
}

extension SessionPromptRestriction {
    var sentence: String {
        switch self {
        case .versionUnknown: String(localized: "Read-only. The agent version could not be identified.")
        case .untestedVersion: String(localized: "Read-only. This agent version has not been tested.")
        case .readOnly: String(localized: "This session is read-only")
        }
    }
}

extension ComposerBlock {
    /// states.md §2: the one sentence, said in the bottom area only.
    var sentence: String {
        switch self {
        case .hubUnreachable: String(localized: "Unable to reach the hub. Messages can be sent once it reconnects.")
        case .deviceOffline(let machine):
            String(localized: "\(machine) is offline. Messages can be sent once it reconnects.")
        case .appOutdated: String(localized: "Update the app to send")
        case .hubOutdated: String(localized: "You can send once the hub is updated")
        }
    }
}

/// The reconnect strip's spinner (motion.md, reconnecting): one turn per `spin`, linear; still under Reduce Motion.
private struct ReconnectSpinner: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var turning = false

    var body: some View {
        Circle()
            .trim(from: 0, to: 0.75)
            .stroke(
                CoveTheme.Colors.text3, style: StrokeStyle(lineWidth: CoveTheme.Size.selectedStroke, lineCap: .round)
            )
            .frame(width: CoveTheme.Size.iconSm, height: CoveTheme.Size.iconSm)
            .rotationEffect(.degrees(turning ? 360 : 0))
            // motion: Reconnect spinner
            .animation(
                reduceMotion ? nil : .linear(duration: CoveTheme.Motion.spin).repeatForever(autoreverses: false),
                value: turning
            )
            .onAppear { turning = !reduceMotion }
            .accessibilityHidden(true)
    }
}
