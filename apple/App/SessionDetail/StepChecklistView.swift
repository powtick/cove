import CoveKit
import SwiftUI

/// Docked step checklist above the composer (`design/components.md` §7):
/// - Shows the single latest active snapshot outside pagination and independent of plan approval.
/// - Expanded by default; collapses to a single compact bar showing the active step title and index.
/// - Auto-compacts while a blocking interaction card or the keyboard is up unless the user explicitly expands.
/// - Never clears or disturbs the composer draft.
struct StepChecklistView: View {
    let checklist: StepChecklistProjection
    let hasBlockingCard: Bool
    let keyboardVisible: Bool

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var userOverride: (scope: String, expanded: Bool)?

    private var scope: String { checklist.turnID ?? "active" }
    private var isExpanded: Bool {
        if let userOverride, userOverride.scope == scope { return userOverride.expanded }
        return !(hasBlockingCard || keyboardVisible)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button {
                let next = !isExpanded
                // motion: Bottom area growing and shrinking
                withAnimation(
                    reduceMotion ? nil : .smooth(duration: next ? CoveTheme.Motion.fast : CoveTheme.Motion.quick)
                ) {
                    userOverride = (scope, next)
                }
            } label: {
                HStack(spacing: CoveTheme.Space.s1) {
                    Image(systemName: "checklist")
                        .font(CoveTheme.Typography.subheadline)
                        .foregroundStyle(CoveTheme.Colors.text2)
                    Text(isExpanded ? String(localized: "Steps") : checklist.currentTitle)
                        .font(CoveTheme.Typography.subheadlineSemibold)
                        .foregroundStyle(CoveTheme.Colors.text)
                        .lineLimit(1)
                    Spacer(minLength: CoveTheme.Space.s1)
                    Text(
                        isExpanded
                            ? String(localized: "\(checklist.completedCount) / \(checklist.totalCount) done")
                            : String(localized: "Step \(checklist.currentIndex + 1) / \(checklist.totalCount)")
                    )
                    .font(CoveTheme.Typography.footnote)
                    .monospacedDigit()
                    .foregroundStyle(CoveTheme.Colors.text2)
                    .fixedSize()
                    Image(systemName: isExpanded ? "chevron.down" : "chevron.up")
                        .font(CoveTheme.Typography.footnote)
                        .foregroundStyle(CoveTheme.Colors.text3)
                }
                .padding(.horizontal, CoveTheme.Space.s2)
                .frame(maxWidth: .infinity, minHeight: CoveTheme.Size.hit, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.cove)
            .accessibilityLabel(isExpanded ? String(localized: "Collapse steps") : String(localized: "Expand steps"))
            .accessibilityValue(checklist.currentTitle)

            if isExpanded {
                Divider()
                    .overlay(CoveTheme.Colors.hair)
                    .padding(.horizontal, CoveTheme.Space.s2)

                ScrollViewReader { proxy in
                    ScrollView {
                        VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
                            ForEach(Array(checklist.entries.enumerated()), id: \.element.id) { index, entry in
                                HStack(alignment: .firstTextBaseline, spacing: CoveTheme.Space.s1) {
                                    Image(systemName: todoIcon(entry.status))
                                        .font(CoveTheme.Typography.footnote)
                                        .foregroundStyle(todoColor(entry.status))
                                    Text(entry.text)
                                        .font(
                                            entry.status == .inProgress
                                                ? CoveTheme.Typography.subheadlineSemibold
                                                : CoveTheme.Typography.subheadline
                                        )
                                        .foregroundStyle(todoTextColor(entry.status))
                                        .fixedSize(horizontal: false, vertical: true)
                                    Spacer(minLength: CoveTheme.Space.tight)
                                    Text(todoStatusLabel(entry.status))
                                        .font(CoveTheme.Typography.footnote)
                                        .foregroundStyle(
                                            entry.status == .inProgress
                                                ? CoveTheme.Colors.text
                                                : entry.status == .failed
                                                    ? CoveTheme.Colors.err : CoveTheme.Colors.text3
                                        )
                                        .fixedSize()
                                }
                                .padding(.vertical, CoveTheme.Space.tight)
                                .id(entry.id)
                                .accessibilityAddTraits(index == checklist.currentIndex ? .isSelected : [])
                            }
                        }
                        .padding(.horizontal, CoveTheme.Space.s2)
                        .padding(.vertical, CoveTheme.Space.s1)
                    }
                    .frame(maxHeight: keyboardVisible ? 120 : 180)
                    .scrollBounceBehavior(.basedOnSize)
                    .onChange(of: checklist.currentIndex, initial: true) { _, idx in
                        guard checklist.entries.indices.contains(idx) else { return }
                        proxy.scrollTo(checklist.entries[idx].id, anchor: .center)
                    }
                }
                // motion: Bottom area growing and shrinking
                .transition(.opacity)
            }
        }
        .coveDock(cornerRadius: CoveTheme.Radius.card)
    }
}
