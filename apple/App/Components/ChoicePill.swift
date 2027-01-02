import SwiftUI

/// A button that says what is chosen and leads to the choice. All the room around its words presses it, at least 44 × 44
/// (verification H7).
struct ChoicePill<Content: View>: View {
    /// The color of the ⌄ after the words; none where nothing says there is more.
    var chevron: Color? = CoveTheme.Colors.text2
    var inset = CoveTheme.Space.s1Half
    @ViewBuilder let content: Content

    var body: some View {
        HStack(spacing: CoveTheme.Space.tight) {
            content
            if let chevron {
                Image(systemName: "chevron.down").foregroundStyle(chevron)
            }
        }
        .lineLimit(1)
        .padding(.horizontal, inset)
        .padding(.vertical, CoveTheme.Space.tight)
        .frame(minWidth: CoveTheme.Size.hit, minHeight: CoveTheme.Size.hit)
        .contentShape(Rectangle())
    }
}

/// Where something goes, over its box: one pill after another, or under it where they don't fit. They touch, so no press
/// between two is lost, and their words start where the box does.
struct ChoicePillRow<Pills: View>: View {
    @ViewBuilder let pills: Pills

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 0) { pills }
            VStack(alignment: .leading, spacing: 0) { pills }
        }
        .buttonStyle(.cove)
        .foregroundStyle(CoveTheme.Colors.text2)
        .padding(.horizontal, -CoveTheme.Space.s1Half)
    }
}
