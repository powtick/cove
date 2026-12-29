import CoveKit
import SwiftUI

/// Inline neutral status banner surfaced when the hub returns `result_unknown { request_id }` (`api.md` §1.4).
///
/// Never replays the write automatically; lets the user query `_cove/request/get` via "Check status".
struct UnknownRequestBannerView: View {
    let notice: UnknownRequestNotice
    let onCheckStatus: () -> Void
    let onDismiss: () -> Void

    var body: some View {
        HStack(spacing: CoveTheme.Space.s1) {
            StatusDotView(state: dotState, size: CoveTheme.Size.dotSmall)

            VStack(alignment: .leading, spacing: 0) {
                Text(titleText)
                    .font(CoveTheme.Typography.footnoteMedium)
                    .foregroundStyle(isFailed ? CoveTheme.Colors.err : CoveTheme.Colors.text)
                Text(detailText)
                    .font(CoveTheme.Typography.footnote)
                    .foregroundStyle(isFailed ? CoveTheme.Colors.err : CoveTheme.Colors.text2)
                    .lineLimit(2)
            }

            Spacer(minLength: CoveTheme.Space.s1)

            if !isFailed {
                Button(action: onCheckStatus) {
                    if notice.isChecking {
                        ProgressView()
                            .frame(minHeight: CoveTheme.Size.send)
                    } else {
                        Text("Check status")
                            .font(CoveTheme.Typography.footnoteMedium)
                            .foregroundStyle(CoveTheme.Colors.text)
                            .padding(.horizontal, CoveTheme.Space.s1Half)
                            .frame(minHeight: CoveTheme.Size.send)
                            .background(CoveTheme.Colors.fill2, in: Capsule())
                    }
                }
                .buttonStyle(.covePill)
                .disabled(notice.isChecking)
            }

            Button(action: onDismiss) {
                Image(systemName: "xmark")
                    .font(CoveTheme.Typography.footnote)
                    .foregroundStyle(CoveTheme.Colors.text3)
            }
            .buttonStyle(.coveWords)
            .accessibilityLabel("Dismiss")
        }
        .padding(.horizontal, CoveTheme.Space.s2)
        .padding(.vertical, CoveTheme.Space.s1)
        .background(isFailed ? CoveTheme.Colors.errBg : CoveTheme.Colors.fill)
        .overlay(alignment: .bottom) {
            Rectangle().fill(CoveTheme.Colors.hair).frame(height: CoveTheme.Size.hairline)
        }
    }

    private var isFailed: Bool {
        if case .failed = notice.state { return true }
        return false
    }

    private var dotState: SessionDotState {
        switch notice.state {
        case .unknown: .waiting
        case .pending: .running
        case .done: .none
        case .failed: .error
        }
    }

    private var titleText: String {
        switch notice.state {
        case .unknown:
            return String(localized: "Result unknown")
        case .pending:
            return String(localized: "Still in progress")
        case .done:
            return String(localized: "Completed")
        case .failed:
            return String(localized: "Action failed")
        }
    }

    private var detailText: String {
        switch notice.state {
        case .unknown:
            return String(localized: "Connection dropped before confirmation. Check status before retrying.")
        case .pending:
            return String(localized: "Waiting for the device to report completion.")
        case .done:
            return String(localized: "The request completed on the device.")
        case .failed(let message):
            return message
        }
    }
}
