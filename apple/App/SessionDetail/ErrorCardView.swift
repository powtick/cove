import CoveKit
import SwiftUI

/// An error inside the turn where it happened, or at the end of the conversation as a fallback (states.md §1):
/// a `raised` block with a red mark, one sentence in the chat tier and “Details ›”, which opens the error name
/// and original words in small monospaced text with a copy button. The page around it keeps its colors; only the mark is red.
struct ErrorCardView: View {
    let sentence: String
    let details: String
    var onRetry: (() -> Void)?

    @State private var showsDetails = false

    var body: some View {
        VStack(alignment: .leading, spacing: CoveTheme.Space.s1) {
            HStack(alignment: .firstTextBaseline, spacing: CoveTheme.Space.s1) {
                Image(systemName: "exclamationmark.circle.fill")
                    .foregroundStyle(CoveTheme.Colors.err)
                Text(sentence)
                    .foregroundStyle(CoveTheme.Colors.prose)
                    .textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .font(CoveTheme.Typography.chat)

            HStack(spacing: CoveTheme.Space.s1) {
                if let onRetry {
                    Button(action: onRetry) {
                        Text("Retry").frame(minWidth: CoveTheme.Size.hit, minHeight: CoveTheme.Size.hit)
                    }
                    .buttonStyle(.cove)
                    .font(CoveTheme.Typography.subheadline)
                }
                if !details.isEmpty {
                    ErrorDetailsButton(expanded: $showsDetails, horizontalInset: CoveTheme.Space.s1)
                        .font(CoveTheme.Typography.footnote)
                }
                Spacer(minLength: 0)
            }

            if showsDetails {
                ErrorDetails(details: details)
            }
        }
        .padding(.horizontal, CoveTheme.Space.s1Half)
        .padding(.top, CoveTheme.Space.s1Half)
        .padding(.bottom, CoveTheme.Space.tight)
        .coveRaised(cornerRadius: CoveTheme.Radius.card)
        // motion: Error appearing
        .transition(.opacity)
    }
}

struct SendFailureRow: View {
    let failure: SessionFailure
    let onResend: (() -> Void)?
    @State private var showsDetails = false

    var body: some View {
        VStack(alignment: .trailing, spacing: CoveTheme.Space.tight) {
            HStack(alignment: .firstTextBaseline, spacing: CoveTheme.Space.s1) {
                Image(systemName: "exclamationmark.circle.fill")
                    .foregroundStyle(CoveTheme.Colors.err)
                    .accessibilityHidden(true)
                Text(failure.sentence).fixedSize(horizontal: false, vertical: true)
                if let onResend {
                    Button(action: onResend) {
                        Text("Resend").frame(minWidth: CoveTheme.Size.hit, minHeight: CoveTheme.Size.hit)
                    }
                    .fixedSize()
                }
                if !failure.details.isEmpty {
                    ErrorDetailsButton(expanded: $showsDetails)
                        .fixedSize()
                }
            }
            .buttonStyle(.cove)
            .font(CoveTheme.Typography.footnote)
            .foregroundStyle(CoveTheme.Colors.text2)
            if showsDetails { ErrorDetails(details: failure.details) }
        }
    }
}

private struct ErrorMotion: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let visible: Bool
    func body(content: Content) -> some View {
        content
            // motion: Error appearing
            .animation(
                reduceMotion ? nil : .smooth(duration: visible ? CoveTheme.Motion.fast : CoveTheme.Motion.quick),
                value: visible)
    }
}

extension View {
    func errorMotion(_ visible: Bool) -> some View {
        modifier(ErrorMotion(visible: visible))
    }
}
