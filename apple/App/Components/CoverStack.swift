import SwiftUI
import UIKit

/// Pages over the tabs. The stack has no bar: the tabs and every page over them bring their own, so a page slides with
/// all that is on it, top and bottom, under the finger too. SwiftUI's stack shares one bar between its pages and
/// shows a tab bar again only once the page is at rest, and it takes any stack inside it for the same one.
struct CoverStack<Tabs: View, Page: View>: UIViewControllerRepresentable {
    @Binding var path: [AppRoute]
    @ViewBuilder let tabs: Tabs
    @ViewBuilder let page: (AppRoute) -> Page

    /// A page with a stack for what it opens, and ‹ back to what it covers.
    struct Cover: View {
        let route: AppRoute
        let page: (AppRoute) -> Page
        let back: () -> Void

        var body: some View {
            NavigationStack {
                page(route).toolbar {
                    ToolbarItem(placement: .topBarLeading) {
                        Button("Back", systemImage: "chevron.backward", action: back)
                    }
                }
            }
        }
    }

    func makeCoordinator() -> CoverGuide { CoverGuide() }

    func makeUIViewController(context: Context) -> UINavigationController {
        let stack = UINavigationController(rootViewController: UIHostingController(rootView: tabs))
        stack.setNavigationBarHidden(true, animated: false)
        context.coordinator.lead(stack)
        return stack
    }

    func updateUIViewController(_ stack: UINavigationController, context: Context) {
        let guide = context.coordinator
        guide.wanted = path
        guide.wentBack = { left in path.removeSubrange(left.clamped(to: path.indices)) }
        guide.makePage = { UIHostingController(rootView: cover($0)) }
        guide.updatePage = { controller, route in
            (controller as? UIHostingController<Cover>)?.rootView = cover(route)
        }
        (stack.viewControllers.first as? UIHostingController<Tabs>)?.rootView = tabs
        for (index, route) in guide.shown.enumerated() {
            guard path.indices.contains(index), path[index] == route, index + 1 < stack.viewControllers.count else {
                break
            }
            guide.updatePage(stack.viewControllers[index + 1], route)
        }
        guide.follow()
    }

    private func cover(_ route: AppRoute) -> Cover {
        Cover(route: route, page: page) {
            // A second tap while the page leaves goes no further.
            if path.last == route { path.removeLast() }
        }
    }
}

/// Keeps the UIKit stack and the path the same, whichever changes first.
@MainActor
final class CoverGuide: NSObject, UINavigationControllerDelegate {
    var wanted: [AppRoute] = []
    private(set) var shown: [AppRoute] = []
    var wentBack: (Range<Int>) -> Void = { _ in }
    var makePage: (AppRoute) -> UIViewController = { _ in UIViewController() }
    var updatePage: (UIViewController, AppRoute) -> Void = { _, _ in }
    private weak var stack: UINavigationController?
    private var swipes: [BackSwipe] = []

    func lead(_ stack: UINavigationController) {
        self.stack = stack
        stack.delegate = self
        swipes = [stack.interactivePopGestureRecognizer, stack.interactiveContentPopGestureRecognizer]
            .compactMap { $0.map { BackSwipe($0, in: stack) } }
    }

    /// Brings the pages in line with the path; one that is still moving gets there first.
    func follow() {
        guard let stack, shown != wanted else { return }
        if let moving = stack.transitionCoordinator {
            moving.animate(alongsideTransition: nil) { [weak self] _ in self?.follow() }
            return
        }
        // Creation finishes on the page that sent the first message. Keep its hosting controller and inner
        // NavigationStack. Replacing the main session from the tree can also retire pages beneath it.
        if shown.count == stack.viewControllers.count - 1, let source = shown.last, source.startsSession,
            wanted.count == 1, case .session = wanted[0], let page = stack.topViewController
        {
            shown = wanted
            updatePage(page, wanted[0])
            if stack.viewControllers.count > 2 {
                stack.setViewControllers([stack.viewControllers[0], page], animated: false)
            }
            return
        }
        // A page the finger just took off is still in `shown`, no longer in the stack.
        let kept = min(zip(shown, wanted).prefix { $0 == $1 }.count, stack.viewControllers.count - 1)
        let pages = Array(stack.viewControllers.prefix(kept + 1)) + wanted.dropFirst(kept).map(makePage)
        shown = wanted
        stack.setViewControllers(pages, animated: stack.view.window != nil)
    }

    func navigationController(_ stack: UINavigationController, didShow page: UIViewController, animated: Bool) {
        let depth = stack.viewControllers.count - 1
        guard depth < shown.count else { return }
        // Only what left: a page opened in the meantime stays in the path and comes next.
        let left = depth..<shown.count
        shown.removeSubrange(left)
        wanted.removeSubrange(left.clamped(to: wanted.indices))
        wentBack(left)
    }
}

/// The system's back swipe for a stack without a bar, which would turn it off: whether it is the stack's turn is said
/// here (a page that opened another one of its own goes back there), what the protocol asks besides stays the system's.
@MainActor
private final class BackSwipe: NSObject, UIGestureRecognizerDelegate {
    private weak var stack: UINavigationController?
    nonisolated(unsafe) private weak var system: (any UIGestureRecognizerDelegate)?

    init(_ swipe: UIGestureRecognizer, in stack: UINavigationController) {
        self.stack = stack
        system = swipe.delegate
        super.init()
        swipe.delegate = self
    }

    func gestureRecognizerShouldBegin(_ swipe: UIGestureRecognizer) -> Bool {
        guard let stack, stack.viewControllers.count > 1, let page = stack.topViewController else { return false }
        return inner(in: page).map { $0.viewControllers.count == 1 } ?? true
    }

    nonisolated override func responds(to selector: Selector!) -> Bool {
        super.responds(to: selector) || asksSystem(selector)
    }

    nonisolated override func forwardingTarget(for selector: Selector!) -> Any? {
        asksSystem(selector) ? system : nil
    }

    nonisolated private func asksSystem(_ selector: Selector) -> Bool {
        protocol_getMethodDescription(UIGestureRecognizerDelegate.self, selector, false, true).name != nil
            && system?.responds(to: selector) == true
    }

    private func inner(in page: UIViewController) -> UINavigationController? {
        page.children.lazy.compactMap { $0 as? UINavigationController ?? self.inner(in: $0) }.first
    }
}
