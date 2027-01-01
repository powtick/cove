import CoveKit
import SwiftUI

/// A grouped section per card lets the system clip the wash and swipe to the same corners.
struct TopicCardRow: View {
    let coordinator: AppCoordinator
    let topic: TopicEntry
    let cards: TopicCards
    let wide: Bool
    let selected: Bool
    let routes: TopicRoutes
    @Binding var asked: TopicActions.Ask?
    let drag: LiftDragGesture
    @State private var more = false
    @State private var revealed = false
    @State private var narrow = false

    var body: some View {
        Button {
            routes.open(topic)
        } label: {
            TopicCard(coordinator: coordinator, topic: topic, cards: cards)
                .opacity(revealed ? 0 : 1)
                .overlay(alignment: .trailing) {
                    // The system slides the leading part of a card completely out of the column.
                    if revealed {
                        Text(verbatim: topic.name)
                            .font(CoveTheme.Typography.subheadlineSemibold)
                            .foregroundStyle(CoveTheme.Colors.text)
                            .lineLimit(2)
                            .frame(width: CoveTheme.Size.hit * 2, alignment: .leading)
                            .padding(.trailing, CoveTheme.Space.s1)
                            .accessibilityHidden(true)
                    }
                }
        }
        .buttonStyle(.coveCell(selected: selected))
        .gesture(drag)
        .onGeometryChange(for: Bool.self) {
            $0.size.width < CoveTheme.Size.hit * 7
        } action: {
            narrow = wide && $0
        }
        .listRowInsets(EdgeInsets())
        .listRowSeparator(.hidden)
        .modifier(
            CardSwipe(revealed: $revealed) {
                Button("Dissolve", systemImage: "rectangle.stack.badge.minus") { asked = .dissolve(topic) }
                    .tint(CoveTheme.Colors.err)
                    .accessibilityLabel("Dissolve Topic")
                if !narrow {
                    Button("Replace", systemImage: "arrow.triangle.2.circlepath") { routes.replaceMain(topic) }
                        .tint(CoveTheme.Colors.text2)
                        .accessibilityLabel("Replace Main Session")
                }
                Button("More", systemImage: "ellipsis") { more = true }
            }
        )
        .confirmationDialog(Text(verbatim: topic.name), isPresented: $more) {
            if narrow {
                Button("Replace Main Session") { routes.replaceMain(topic) }
            }
            TopicMenuItems(topic: topic, asked: $asked, routes: routes).options
        }
        .accessibilityLabel(Text(verbatim: topic.name))
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityIdentifier("topic-card")
    }
}

private struct CardSwipe<Actions: View>: ViewModifier {
    @Binding var revealed: Bool
    @ViewBuilder let actions: Actions

    func body(content: Content) -> some View {
        if #available(iOS 27.0, *) {
            content.swipeActions(edge: .trailing, allowsFullSwipe: false) {
                actions
            } onPresentationChanged: {
                revealed = $0
            }
        } else {
            content.swipeActions(edge: .trailing, allowsFullSwipe: false) { actions }
        }
    }
}
