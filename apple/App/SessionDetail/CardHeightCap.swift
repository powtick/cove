import CoveKit
import SwiftUI

/// The heights a card's cap is taken from (components §7), measured once by the session page.
struct SessionPageHeights: Equatable {
    /// The window from top to bottom: what “Screen height” means on a phone.
    var screen: CGFloat
    /// Between the title bar and the keyboard (or home indicator).
    var page: CGFloat

    var keyboard = false
    var chatLine = CoveTheme.Chat.lineHeight

    func layout(form: Bool, composer: CGFloat, composing: Bool, editing: Bool, expanded: Bool) -> SessionCardLayout {
        SessionCardLayout(
            keyboard: keyboard, composing: composing, editingCard: editing, expanded: expanded,
            page: page, composer: composer, gaps: CoveTheme.Space.s1 * 3 + (keyboard ? CoveTheme.Size.fade : 0),
            chatLine: chatLine, restingLimit: form ? page : screen * CoveTheme.Size.cardScreenShare,
            minimumCard: CoveTheme.Size.hit)
    }
}

extension EnvironmentValues {
    /// Set by the session page; nil elsewhere (the plan reader), where a card is as tall as it needs.
    @Entry var sessionPageHeights: SessionPageHeights?
}

extension View {
    func measureSessionPage(_ pageHeights: Binding<SessionPageHeights?>, chatLine: CGFloat) -> some View {
        background {
            // Compare the actual page with the same container allowing only keyboard overlap.
            // A floating keyboard does not shrink the page. Neither does a hardware keyboard.
            GeometryReader { page in
                let available = page.size.height
                Color.clear
                    .onGeometryChange(for: SessionPageHeights.self) { [chatLine] resting in
                        SessionPageHeights(
                            screen: resting.size.height + resting.safeAreaInsets.top + resting.safeAreaInsets.bottom,
                            page: available, keyboard: resting.size.height > available, chatLine: chatLine)
                    } action: {
                        pageHeights.wrappedValue = $0
                    }
                    .ignoresSafeArea(.keyboard, edges: .bottom)
            }
        }
    }

    /// Marks the part of a card that scrolls once the card reaches its cap.
    func cardScrollingBody() -> some View {
        layoutValue(key: CardScrollingBodyKey.self, value: true)
    }
}

private struct CardScrollingBodyKey: LayoutValueKey {
    static let defaultValue = false
}

/// On a short screen the fixed header and footer may not leave even one tappable row.
/// In that case let the entire card scroll so every detail and choice is still reachable.
struct CappedCardColumn<Content: View>: View {
    let cap: CGFloat?
    @ViewBuilder let content: () -> Content

    @State private var measured: CGFloat?
    var body: some View {
        if let cap {
            // Keep one scroll container as the keyboard moves, so the field never loses focus.
            ScrollView {
                CardColumnLayout(cap: cap) { content() }
                    .onGeometryChange(for: CGFloat.self) {
                        $0.size.height
                    } action: {
                        measured = $0
                    }
            }
            .frame(height: min(measured ?? cap, cap))
            .scrollBounceBehavior(.basedOnSize)
            .scrollDismissesKeyboard(.interactively)
        } else {
            CardColumnLayout(cap: nil) { content() }
        }
    }
}

/// A card's column: every part at its own height, top to bottom, except the scrolling body, which gets what is
/// left of `cap` (at most its own height). The body is a `ViewThatFits` of itself and itself in a scroll view, so
/// a short card stays as tall as what it holds and a long one scrolls inside.
private struct CardColumnLayout: Layout {
    let cap: CGFloat?

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let heights = self.heights(width: proposal.width, subviews: subviews)
        let width = proposal.width ?? subviews.map { $0.sizeThatFits(.unspecified).width }.max() ?? 0
        return CGSize(width: width, height: heights.reduce(0, +))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y = bounds.minY
        for (subview, height) in zip(subviews, heights(width: bounds.width, subviews: subviews)) {
            subview.place(
                at: CGPoint(x: bounds.minX, y: y),
                anchor: .topLeading,
                proposal: ProposedViewSize(width: bounds.width, height: height)
            )
            y += height
        }
    }

    private func heights(width: CGFloat?, subviews: Subviews) -> [CGFloat] {
        var heights = subviews.map { $0.sizeThatFits(ProposedViewSize(width: width, height: nil)).height }
        guard let cap, let body = subviews.firstIndex(where: { $0[CardScrollingBodyKey.self] }) else {
            return heights
        }
        let others = heights.enumerated().filter { $0.offset != body }.map(\.element).reduce(0, +)
        if cap - others < CoveTheme.Size.hit { return heights }
        let room = min(heights[body], max(CoveTheme.Size.hit, cap - others))
        heights[body] = subviews[body].sizeThatFits(ProposedViewSize(width: width, height: room)).height
        return heights
    }
}
