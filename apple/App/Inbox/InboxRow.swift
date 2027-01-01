import CoveKit
import SwiftUI

/// One matter (design/inbox.md §3): whose it is, what it says, the session or automation it is about, and when. Swiping
/// it left ticks it off or puts it off; just moved, it stays faded with Undo.
struct InboxRow: View {
    let item: InboxItem
    let coordinator: AppCoordinator
    let moved: Bool
    let reachable: Bool
    let inside: Bool
    let inbox: InboxModel
    let onOpen: () -> Void

    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        if moved {
            HStack(spacing: CoveTheme.Space.s1) {
                words.opacity(CoveTheme.Opacity.idle)
                Button("Undo") { inbox.undo(item.id) }
                    .buttonStyle(.coveWords)
                    .foregroundStyle(CoveTheme.Colors.text)
                    .frame(minHeight: CoveTheme.Size.hit)
                    // The row keeps its height.
                    .padding(.vertical, -CoveTheme.Space.s1)
            }
            .padding(.leading, inside ? CoveTheme.Space.s2 : 0)
        } else {
            Button(action: onOpen) {
                words.padding(.leading, inside ? CoveTheme.Space.s2 : 0)
            }
            .buttonStyle(.coveLabelRow)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(
                Text(
                    verbatim: [
                        item.text, item.pluginAccount == nil ? item.pluginName : nil,
                        item.agent.map { AgentDisplay.name(for: $0) }, item.subtitle,
                    ]
                    .compactMap { $0 }.joined(separator: ", "))
            )
            .accessibilityValue(Text(verbatim: AutomationText.past(item.date, now: Date())))
            .accessibilityAddTraits(.isButton)
            .accessibilityIdentifier("inbox-row")
            .swipeActions(edge: .trailing, allowsFullSwipe: true) { if reachable { actions } }
        }
    }

    /// The one at the edge first: a full swipe does it.
    @ViewBuilder private var actions: some View {
        if !item.waits {
            Button("COVE_INBOX_DONE", systemImage: "checkmark") { inbox.move(item, to: .done) }
                .tint(CoveTheme.Colors.ok)
        }
        if item.place == .later {
            Button("Move Back", systemImage: "arrow.uturn.backward") { inbox.move(item, to: .open) }
                .tint(CoveTheme.Colors.text3)
        } else {
            Button("Later", systemImage: "clock") { inbox.move(item, to: .later) }
                .tint(CoveTheme.Colors.text3)
        }
    }

    private var words: some View {
        HStack(alignment: .firstTextBaseline, spacing: CoveTheme.Space.s1) {
            InboxMark(coordinator: coordinator, item: item)
                .alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + CoveTheme.Space.s1Half / 2 }
            VStack(alignment: .leading, spacing: CoveTheme.Space.tight / 2) {
                typeSize.line {
                    Text(verbatim: item.text)
                        .foregroundStyle(tone)
                        .lineLimit(typeSize.isAccessibilitySize ? 4 : 2)
                    if !typeSize.isAccessibilitySize { Spacer(minLength: CoveTheme.Space.s1) }
                    TimelineView(.everyMinute) { context in
                        Text(verbatim: AutomationText.past(item.date, now: context.date))
                            .font(CoveTheme.Typography.footnote)
                            .monospacedDigit()
                            .foregroundStyle(CoveTheme.Colors.text3)
                    }
                    .fixedSize()
                }
                Text(verbatim: item.subtitle)
                    .font(CoveTheme.Typography.footnote)
                    .foregroundStyle(CoveTheme.Colors.text2)
                    .lineLimit(typeSize.isAccessibilitySize ? 2 : 1)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
    }

    /// What failed is red; what was looked at steps back.
    private var tone: Color {
        if item.kind == .error { return CoveTheme.Colors.err }
        return item.seen ? CoveTheme.Colors.text2 : CoveTheme.Colors.text
    }
}
