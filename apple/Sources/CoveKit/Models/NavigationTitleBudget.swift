import Foundation

/// Width limits for inline navigation titles and their `branch · device` subtitles
/// (`design/components.md` §5, `design/foundations.md` §Truncation).
public enum NavigationTitleBudget {
    /// Widths allocated to the two segments of a `branch · device` subtitle.
    public struct SubtitleWidths: Equatable, Sendable {
        public let branch: CGFloat
        public let device: CGFloat

        public init(branch: CGFloat, device: CGFloat) {
            self.branch = branch
            self.device = device
        }
    }

    /// Maximum width for content between leading and trailing navigation bar controls.
    ///
    /// Returns `.infinity` before the page width has been measured so the title never collapses to zero.
    public static func maxWidth(
        pageWidth: CGFloat,
        edgeMargin: CGFloat,
        controlGap: CGFloat,
        leadingControls: CGFloat,
        trailingControls: CGFloat,
        titleMenuChevron: CGFloat = 0
    ) -> CGFloat {
        guard pageWidth > 0 else { return .infinity }
        let leading = edgeMargin + (leadingControls > 0 ? leadingControls + controlGap : 0)
        let trailing = edgeMargin + (trailingControls > 0 ? trailingControls + controlGap : 0)
        return max(0, pageWidth - leading - trailing - titleMenuChevron)
    }

    /// Splits available subtitle width between `branch` and `device`.
    ///
    /// Both keep their full width when they fit. Otherwise `device` takes at most half of the
    /// remaining budget (plus any room `branch` leaves unused), and both truncate in the middle.
    public static func subtitleWidths(
        available: CGFloat,
        branchIdeal: CGFloat,
        separator: CGFloat,
        deviceIdeal: CGFloat
    ) -> SubtitleWidths {
        let budget = max(0, available - separator)
        guard branchIdeal + deviceIdeal > budget else {
            return SubtitleWidths(branch: branchIdeal, device: deviceIdeal)
        }
        let deviceShare = max(budget / 2, budget - branchIdeal)
        let device = min(deviceIdeal, deviceShare)
        let branch = min(branchIdeal, max(0, budget - device))
        return SubtitleWidths(branch: branch, device: device)
    }
}
