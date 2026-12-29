import SwiftUI

/// A form's row that opens the system menu wherever it is tapped: what is chosen, and the choice.
struct MenuRow<Items: View>: View {
    let title: String
    let value: String?
    var truncation = Text.TruncationMode.middle
    /// Whether this row is the one taken, where it is one of several to choose from.
    var chosen: Bool?
    @ViewBuilder let items: Items

    @Environment(\.isEnabled) private var enabled

    var body: some View {
        Menu {
            items
        } label: {
            HStack(spacing: CoveTheme.Space.s1) {
                if let chosen { ChoiceCheck(on: chosen) }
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
        .accessibilityAddTraits(chosen == true ? .isSelected : [])
    }
}

/// Before each of several ways to choose from, where the row's end has something else: a check on the one taken, its
/// room on the others.
struct ChoiceCheck: View {
    let on: Bool

    var body: some View {
        Image(systemName: "checkmark")
            .foregroundStyle(CoveTheme.Colors.text)
            .opacity(on ? 1 : 0)
            .accessibilityHidden(true)
    }
}
