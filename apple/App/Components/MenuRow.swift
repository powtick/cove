import SwiftUI

/// A form's row that opens the system menu wherever it is tapped: what is chosen, and the choice.
struct MenuRow<Items: View>: View {
    let title: String
    let value: String?
    var truncation = Text.TruncationMode.middle
    @ViewBuilder let items: Items

    @Environment(\.isEnabled) private var enabled

    var body: some View {
        Menu {
            items
        } label: {
            HStack(spacing: CoveTheme.Space.s1) {
                Text(verbatim: title)
                    .foregroundStyle(enabled ? CoveTheme.Colors.text : CoveTheme.Colors.text3)
                    .layoutPriority(1)
                Spacer(minLength: CoveTheme.Space.s1)
                Text(verbatim: value ?? "")
                    .foregroundStyle(CoveTheme.Colors.text2)
                    .lineLimit(1)
                    .truncationMode(truncation)
                Image(systemName: "chevron.up.chevron.down")
                    .font(CoveTheme.Typography.footnote)
                    .foregroundStyle(CoveTheme.Colors.text3)
            }
            .frame(minHeight: CoveTheme.Size.hit)
            .contentShape(Rectangle())
        }
        .listRowInsets(.vertical, 0)
        .accessibilityLabel(title)
        .accessibilityValue(value ?? "")
    }
}
