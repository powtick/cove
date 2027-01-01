import CoveKit
import SwiftUI

/// Group once for the list. Only visible cards parse a preview.
struct TopicCards {
    let members: [ScopedTopicID?: [SessionListEntry]]
    let inbox: [ScopedSessionID?: [InboxItem]]
    let named: Bool

    @MainActor init(store: AppStore) {
        let domains = store.shownDomains
        named = domains.count > 1
        let sessions = domains.flatMap { $0.sessionListEntries(includingTurns: true) }
        members = Dictionary(grouping: sessions.filter { $0.topic != nil }, by: \.topic)
        inbox = Dictionary(grouping: store.inboxItems, by: \.session)
    }
}

/// The mark speaks for everyone. Only the main session supplies the text and time.
struct TopicCard: View {
    let coordinator: AppCoordinator
    let topic: TopicEntry
    let cards: TopicCards

    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .subheadline) private var logo = CoveTheme.Size.iconSm
    @ScaledMetric(relativeTo: .footnote) private var glyph = CoveTheme.Size.iconSm
    @ScaledMetric(relativeTo: .subheadline) private var titleHeight = CoveTheme.Size.tag

    var body: some View {
        let sessions = cards.members[topic.id] ?? []
        let state = TopicRules.state(of: topic, in: sessions)
        let mark = TopicMark(lead: state.lead, waiting: state.waiting)
        let main = sessions.first { $0.id == topic.main }
        let domain = coordinator.appStore.domain(id: topic.id.domainID)
        let preview = TopicPreview(main: main, inbox: cards.inbox[topic.main] ?? []) { sender in
            domain?.sessions[sender.sessionID]?.summary.title
        }
        let time = preview.date.map { AutomationText.past($0, now: Date()) }
        let column = max(logo, glyph)
        VStack(alignment: .leading, spacing: CoveTheme.Space.tight / 2) {
            HStack(spacing: CoveTheme.Space.s1) {
                Group {
                    if cards.named, let domain {
                        DomainMark(coordinator: coordinator, domain: domain, size: logo)
                    } else {
                        Color.clear
                    }
                }.frame(width: column, height: logo)
                Text(verbatim: topic.name)
                    .font(CoveTheme.Typography.subheadlineSemibold)
                    .foregroundStyle(CoveTheme.Colors.text)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if let time, !typeSize.isAccessibilitySize {
                    Text(verbatim: time)
                        .font(CoveTheme.Typography.footnote)
                        .foregroundStyle(CoveTheme.Colors.text3)
                        .monospacedDigit()
                        .fixedSize()
                }
                if state.lead != .none || state.waiting > 0 { mark.fixedSize() }
            }
            .lineLimit(1)
            .frame(minHeight: titleHeight)
            HStack(alignment: .top, spacing: CoveTheme.Space.s1) {
                AgentMarkView(agentID: main?.agent ?? "", state: main?.dotState, size: glyph)
                    .frame(width: column)
                Text(verbatim: preview.text.isEmpty ? " " : preview.text)
                    .font(CoveTheme.Typography.footnote)
                    .foregroundStyle(ink(preview.ink))
                    .lineLimit(2, reservesSpace: true)
                    .frame(maxWidth: .infinity, alignment: .topLeading)
            }
        }
        .padding(.horizontal, CoveTheme.Space.s2)
        .padding(.vertical, CoveTheme.Space.s1Half)
        .frame(maxWidth: .infinity, minHeight: CoveTheme.Size.hit, alignment: .leading)
        .opacity(topic.isOver ? CoveTheme.Opacity.subtle : 1)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: topic.name))
        .accessibilityValue(
            Text(verbatim: [mark.spoken, preview.text, time ?? ""].filter { !$0.isEmpty }.joined(separator: ", ")))
    }

    private func ink(_ ink: TopicPreview.Ink) -> Color {
        switch ink {
        case .ordinary: CoveTheme.Colors.text2
        case .waiting: CoveTheme.Colors.text
        case .error: CoveTheme.Colors.err
        }
    }
}
