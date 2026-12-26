import CoveKit
import SwiftUI

/// The tabs of a narrow window (modules §1). Every tab keeps its own way back.
enum HomeTab: Hashable {
    case sessions, manage
    /// Not a page: the place the system keeps apart at the bar's end, where the domain filter lies.
    case filter
}

/// The system tab bar with the domain filter at its end. The bar draws its own round button there and shows it as
/// glass; `FilterPlace` finds that button, hides it and says where it is, and the filter's menu takes its place.
struct HomeTabs<Sessions: View, Manage: View>: View {
    let coordinator: AppCoordinator
    @Binding var tab: HomeTab
    /// Whether the bar is on screen: a session's page has none, and its send button is where the filter was.
    let showsBar: Bool
    @ViewBuilder let sessions: Sessions
    @ViewBuilder let manage: Manage

    @State private var place: CGRect?

    private var filters: Bool { coordinator.appStore.hasDomainFilter }

    var body: some View {
        TabView(selection: Binding(get: { tab }, set: { if $0 != .filter { tab = $0 } })) {
            Tab("Sessions", systemImage: "bubble.left.and.bubble.right", value: HomeTab.sessions) { sessions.tint(nil) }
            Tab("Manage", systemImage: "square.grid.2x2", value: HomeTab.manage) { manage.tint(nil) }
                // design-lint: allow H9 the mark on the tab, not a sentence
                .badge(coordinator.manageNeedsAttention ? Text(verbatim: "!") : nil)
            if filters {
                Tab(value: HomeTab.filter, role: .search) {
                    NavigationStack { Color.clear }.searchable(text: .constant(""))
                } label: {
                    // Blank: the filter's own mark is drawn over it.
                    Label {
                        Text("Domain")
                    } icon: {
                        Image(uiImage: UIImage())
                    }
                }
            }
        }
        .tabViewSearchActivation(.searchTabSelection)
        .tabBarMinimizeBehavior(.never)
        // The bar's own selection is neutral; the pages keep the system's tint.
        .tint(CoveTheme.Colors.text)
        .background { FilterPlace(shown: filters && showsBar, place: $place) }
        .overlay {
            if filters, showsBar, let place {
                DomainFilterMenu(coordinator: coordinator)
                    .frame(width: place.width, height: place.height)
                    .contentShape(.circle)
                    .position(x: place.midX, y: place.midY)
                    .ignoresSafeArea()
            }
        }
    }
}

extension View {
    /// Fades a list out under the tab bar: the filter's logo has no ground of its own, and a row's mark passing beside
    /// it would read as its badge.
    func fadesUnderTabBar(_ on: Bool = true, ground: Color = CoveTheme.Colors.win) -> some View {
        safeAreaInset(edge: .bottom, spacing: 0) {
            if on { Color.clear.frame(height: 0).background { CoveBottomFade(ground: ground) } }
        }
    }
}

extension AppCoordinator {
    /// The mark on “Manage”: a device error, an unseen failed run, a plugin that stopped, or an app too old for a hub.
    var manageNeedsAttention: Bool {
        hasDeviceModuleError || hasFailedScheduledTask || hasPluginProblem || appUpdate.state.showsSettingsDot
    }
}

/// Finds the round button the system tab bar keeps for search, hides it, and reports its place in the window. Should a
/// system lay its bar out in a way this does not know, the place is where the button usually is, over the system's own.
private struct FilterPlace: UIViewRepresentable {
    let shown: Bool
    @Binding var place: CGRect?

    func makeUIView(context: Context) -> Finder { Finder() }

    func updateUIView(_ finder: Finder, context: Context) {
        finder.shown = shown
        finder.found = { frame in
            if place != frame { place = frame }
        }
        finder.look()
    }

    final class Finder: UIView {
        var shown = false
        var found: (CGRect) -> Void = { _ in }
        private var looking: Task<Void, Never>?

        /// The button's side, and its distance from the window's bottom and trailing edges.
        private static let usual = (side: CGFloat(62), margin: CGFloat(21))

        override func didMoveToWindow() {
            super.didMoveToWindow()
            look()
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            look()
        }

        /// The bar lays its buttons out after the pages, and again as it comes back: look now and shortly after.
        func look() {
            looking?.cancel()
            guard shown, window != nil else { return }
            looking = Task { [weak self] in
                var placed = false
                for wait in [0, 0.1, 0.3, 0.6] {
                    try? await Task.sleep(for: .seconds(wait))
                    guard !Task.isCancelled, let self, let window else { return }
                    guard let bar = Self.tabBar(in: window), let button = Self.roundButton(in: bar, of: bar) else {
                        continue
                    }
                    button.alpha = 0
                    let frame = button.convert(button.bounds, to: window)
                    guard window.bounds.contains(frame) else { continue }
                    placed = true
                    found(frame)
                }
                guard !placed, let self, let window else { return }
                let (side, margin) = Self.usual
                let leftToRight = effectiveUserInterfaceLayoutDirection == .leftToRight
                found(
                    CGRect(
                        x: leftToRight ? window.bounds.width - margin - side : margin,
                        y: window.bounds.height - margin - side, width: side, height: side))
            }
        }

        private static func tabBar(in view: UIView) -> UITabBar? {
            if let bar = view as? UITabBar { return bar }
            return view.subviews.lazy.compactMap(tabBar).first
        }

        /// The outermost round view at the bar's trailing end, the size of a button.
        private static func roundButton(in view: UIView, of bar: UITabBar) -> UIView? {
            for child in view.subviews {
                let frame = child.convert(child.bounds, to: bar)
                let round = abs(frame.width - frame.height) < 2 && (44...80).contains(frame.width)
                let trailing =
                    bar.effectiveUserInterfaceLayoutDirection == .rightToLeft
                    ? frame.midX < bar.bounds.width / 4 : frame.midX > bar.bounds.width * 3 / 4
                if round, trailing { return child }
                if let inner = roundButton(in: child, of: bar) { return inner }
            }
            return nil
        }
    }
}
