import SwiftUI

/// “Details ›” (states.md §1). In the conversation it opens like a step: the tapped line stays where it is and the
/// details take their height at once, below it (motion.md “Tool row, thinking expanding / collapsing”).
struct ErrorDetailsButton: View {
    @Binding var expanded: Bool
    var horizontalInset: CGFloat = 0
    @Environment(\.prepareStepToggle) private var prepareToggle

    var body: some View {
        Button {
            prepareToggle.perform(expanded)
            var still = Transaction()
            still.disablesAnimations = true
            withTransaction(still) { expanded.toggle() }
        } label: {
            HStack(spacing: CoveTheme.Space.tight) {
                Text("Details")
                Image(systemName: expanded ? "chevron.down" : "chevron.right")
            }
            .foregroundStyle(CoveTheme.Colors.text2)
            .padding(.horizontal, horizontalInset)
            .frame(minHeight: CoveTheme.Size.hit)
        }
        .buttonStyle(.cove)
    }
}

struct ErrorDetails: View {
    let details: String
    @State private var copied = false

    var body: some View {
        HStack(alignment: .top, spacing: 0) {
            Text(verbatim: details)
                .font(CoveTheme.Typography.code)
                .foregroundStyle(CoveTheme.Colors.text2)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.vertical, CoveTheme.Space.s1)
            CopyButton(text: details, copied: $copied)
        }
        .padding(.leading, CoveTheme.Space.codeX)
        .background(CoveTheme.Colors.fill, in: RoundedRectangle(cornerRadius: CoveTheme.Radius.row))
    }
}
