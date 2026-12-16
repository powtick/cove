import Foundation
import Testing

@testable import CoveKit

struct NavigationTitleBudgetTests {
    @Test func unmeasuredPageReturnsInfinity() {
        #expect(
            NavigationTitleBudget.maxWidth(
                pageWidth: 0, edgeMargin: 16, controlGap: 8, leadingControls: 44, trailingControls: 44,
                titleMenuChevron: 24) == .infinity)
        #expect(
            NavigationTitleBudget.maxWidth(
                pageWidth: -10, edgeMargin: 16, controlGap: 8, leadingControls: 44, trailingControls: 44) == .infinity)
    }

    @Test func activeSessionLeavesRoomForBackFilesAndChevron() {
        // 393pt iPhone: 16+44+8 leading, 16+44+8 trailing, 24 title-menu chevron.
        let title = NavigationTitleBudget.maxWidth(
            pageWidth: 393, edgeMargin: 16, controlGap: 8, leadingControls: 44, trailingControls: 44,
            titleMenuChevron: 24)
        let subtitle = NavigationTitleBudget.maxWidth(
            pageWidth: 393, edgeMargin: 16, controlGap: 8, leadingControls: 44, trailingControls: 44)
        #expect(title == 233)
        #expect(subtitle == 257)
    }

    @Test func archivedSessionReclaimsTrailingControlSpace() {
        let width = NavigationTitleBudget.maxWidth(
            pageWidth: 393, edgeMargin: 16, controlGap: 8, leadingControls: 44, trailingControls: 0,
            titleMenuChevron: 24)
        // Leading 16+44+8 = 68, trailing edge margin 16, chevron 24 -> 285.
        #expect(width == 285)
    }

    @Test func narrowSplitColumnNeverGoesNegative() {
        let narrow = NavigationTitleBudget.maxWidth(
            pageWidth: 320, edgeMargin: 16, controlGap: 8, leadingControls: 44, trailingControls: 44,
            titleMenuChevron: 24)
        #expect(narrow == 160)

        let cramped = NavigationTitleBudget.maxWidth(
            pageWidth: 120, edgeMargin: 16, controlGap: 8, leadingControls: 44, trailingControls: 44,
            titleMenuChevron: 24)
        #expect(cramped == 0)
    }

    @Test func noControlsReservesOnlyHorizontalMargins() {
        let width = NavigationTitleBudget.maxWidth(
            pageWidth: 393, edgeMargin: 16, controlGap: 8, leadingControls: 0, trailingControls: 0)
        #expect(width == 361)
    }

    @Test func subtitleKeepsBothSegmentsFullWhenTheyFit() {
        let split = NavigationTitleBudget.subtitleWidths(
            available: 250, branchIdeal: 42, separator: 12, deviceIdeal: 68)
        #expect(split == .init(branch: 42, device: 68))
    }

    @Test func subtitleCapsDeviceAtHalfWhenBothOverflow() {
        let split = NavigationTitleBudget.subtitleWidths(
            available: 212, branchIdeal: 240, separator: 12, deviceIdeal: 220)
        #expect(split == .init(branch: 100, device: 100))
    }

    @Test func subtitleKeepsShortDeviceFullWhileTruncatingLongBranch() {
        let split = NavigationTitleBudget.subtitleWidths(
            available: 212, branchIdeal: 260, separator: 12, deviceIdeal: 54)
        #expect(split == .init(branch: 146, device: 54))
    }

    @Test func subtitleLetsLongDeviceUseRoomLeftByShortBranch() {
        let split = NavigationTitleBudget.subtitleWidths(
            available: 212, branchIdeal: 32, separator: 12, deviceIdeal: 240)
        #expect(split == .init(branch: 32, device: 168))
    }

    @Test func subtitleNeverProducesNegativeWidths() {
        let split = NavigationTitleBudget.subtitleWidths(
            available: 8, branchIdeal: 100, separator: 12, deviceIdeal: 100)
        #expect(split == .init(branch: 0, device: 0))
    }
}
