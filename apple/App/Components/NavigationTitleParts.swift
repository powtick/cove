import CoveKit
import SwiftUI

/// Inline navigation bar width caps derived from the page's own width (never `UIScreen.main`).
enum NavigationTitleWidth {
    /// Base width reserved for text toolbar buttons (`Edit`, `Cancel`, `Done`, or background status/duration).
    static let textButtonBase = CoveTheme.Size.hit + CoveTheme.Space.s2
    /// Base width reserved for the system `ToolbarTitleMenu` disclosure chevron.
    static let titleMenuChevronBase = CoveTheme.Size.markLarge

    /// Footprint of a circular icon bar button (`coveIconFrame` inside `coveCircle`) at the active Dynamic Type size.
    static func circleButton(scaledIcon: CGFloat) -> CGFloat {
        CoveTheme.Size.iconFace(minimum: CoveTheme.Size.hit, scaledIcon: scaledIcon)
    }

    static func cap(
        pageWidth: CGFloat,
        leading: CGFloat = CoveTheme.Size.hit,
        trailing: CGFloat = 0,
        titleMenuChevron: CGFloat = 0
    ) -> CGFloat {
        NavigationTitleBudget.maxWidth(
            pageWidth: pageWidth,
            edgeMargin: CoveTheme.Space.s2,
            controlGap: CoveTheme.Space.s1,
            leadingControls: leading,
            trailingControls: trailing,
            titleMenuChevron: titleMenuChevron
        )
    }
}

extension View {
    /// Tracks this page's own width so inline navigation titles stay between bar controls.
    func measurePageWidth(_ width: Binding<CGFloat>) -> some View {
        onGeometryChange(for: CGFloat.self) {
            $0.size.width
        } action: {
            width.wrappedValue = $0
        }
    }

    /// Sets `.navigationTitle` only when this destination owns a title.
    @ViewBuilder
    func optionalNavigationTitle(_ title: String?) -> some View {
        if let title {
            navigationTitle(title)
        } else {
            self
        }
    }
}

/// One-line `branch · device` subtitle for the session title bar (`design/components.md` §5,
/// `design/foundations.md` §Truncation).
struct SessionTitleSubtitle: View {
    let branch: String
    let device: String

    static func hasContent(branch: String, device: String) -> Bool {
        !branch.isEmpty || !device.isEmpty
    }

    private var combined: String {
        [branch, device].filter { !$0.isEmpty }.joined(separator: " · ")
    }

    var body: some View {
        Group {
            if !branch.isEmpty && !device.isEmpty {
                SubtitleSplitLayout {
                    Text(verbatim: branch).truncationMode(.middle)
                    Text(verbatim: " · ")
                    Text(verbatim: device).truncationMode(.middle)
                }
            } else if !combined.isEmpty {
                Text(verbatim: combined).truncationMode(.middle)
            }
        }
        .font(CoveTheme.Typography.footnote)
        .foregroundStyle(CoveTheme.Colors.text2)
        .lineLimit(1)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(Text(verbatim: combined))
        .accessibilityIdentifier("session-subtitle")
    }
}

private struct SubtitleSplitLayout: Layout {
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        guard subviews.count == 3 else { return .zero }
        let ideal = subviews.map { $0.sizeThatFits(.unspecified) }
        let height = ideal.map(\.height).max() ?? 0
        guard let width = proposal.width, width.isFinite else {
            return CGSize(width: ideal.map(\.width).reduce(0, +), height: height)
        }
        let split = NavigationTitleBudget.subtitleWidths(
            available: width, branchIdeal: ideal[0].width, separator: ideal[1].width, deviceIdeal: ideal[2].width)
        let separator = min(ideal[1].width, max(0, width - split.branch - split.device))
        return CGSize(width: min(width, split.branch + separator + split.device), height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        guard subviews.count == 3 else { return }
        let ideal = subviews.map { $0.sizeThatFits(.unspecified) }
        let split = NavigationTitleBudget.subtitleWidths(
            available: bounds.width, branchIdeal: ideal[0].width, separator: ideal[1].width,
            deviceIdeal: ideal[2].width)
        let separator = min(ideal[1].width, max(0, bounds.width - split.branch - split.device))
        let widths = [split.branch, separator, split.device]
        var x = bounds.minX
        for (subview, width) in zip(subviews, widths) {
            subview.place(
                at: CGPoint(x: x, y: bounds.midY),
                anchor: .leading,
                proposal: ProposedViewSize(width: width, height: bounds.height)
            )
            x += width
        }
    }
}
