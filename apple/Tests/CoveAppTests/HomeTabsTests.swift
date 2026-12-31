import CoveKit
import SwiftUI
import XCTest

@testable import Cove

/// The bars of a tab's page are part of it (`design/modules.md` §1): opening a session and going back moves them with
/// the page in every frame, and neither goes early nor comes late.
@MainActor
final class HomeTabsTests: XCTestCase {
    private struct Fixture: Decodable {
        let sessions: [CoveSession]
        let devices: [Device]
    }

    /// Where the page, its tab bar and its navigation bar are drawn in one frame.
    private struct Frame {
        let page, tabs, top: CGFloat
        let opacity: Float
    }

    func testBarsMoveWithTheirPage() async throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .phone, "Only a narrow window has tabs")
        let (coordinator, session) = try makeCoordinator()
        await coordinator.start()
        let notifications = PushNotifications()
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        let host = UIHostingController(rootView: RootView(coordinator: coordinator, notifications: notifications))
        window.rootViewController = host
        window.isHidden = false
        defer { window.isHidden = true }

        let screen = Screen()
        defer { screen.stop() }
        let stack = try await screen.first { self.first(UINavigationController.self, in: host) }
        let page = try XCTUnwrap(stack.viewControllers.first?.view)
        let tabs = try await screen.first { self.first(UITabBar.self, in: page) }
        let top = try await screen.first { self.first(UINavigationBar.self, in: page) }

        for opening in [true, false] {
            if opening {
                notifications.openedLocalSession = session
            } else {
                stack.popViewController(animated: true)
            }
            var frames: [Frame] = []
            // A bar that comes late comes after the page is at rest: watch on for a while.
            var rest = 0
            _ = try await screen.first {
                if page.window != nil {
                    frames.append(
                        Frame(
                            page: self.shownX(page, in: window), tabs: self.shownX(tabs, in: window),
                            top: self.shownX(top, in: window),
                            opacity: self.shownOpacity(tabs) * self.shownOpacity(top)))
                }
                let arrived = stack.viewControllers.count == (opening ? 2 : 1) && stack.transitionCoordinator == nil
                rest = arrived ? rest + 1 : 0
                return rest > 30 ? true : nil
            }
            XCTAssertGreaterThan(
                frames.count { $0.page < -1 }, 2, "The page slides \(opening ? "away" : "back") in the open")
            for frame in frames {
                XCTAssertEqual(frame.tabs, frame.page, accuracy: 0.5)
                XCTAssertEqual(frame.top, frame.page, accuracy: 0.5)
                XCTAssertEqual(frame.opacity, 1, accuracy: 0.01)
            }
            if opening { try checkBackSwipe(of: stack) }
        }
    }

    func testCreationKeepsTheVisibleControllerAndOneStepBack() throws {
        let topic = ScopedTopicID(domainID: "home", topicID: "export")
        let old = AppRoute.session(ScopedSessionID(domainID: "home", sessionID: "old"))
        let created = AppRoute.session(ScopedSessionID(domainID: "home", sessionID: "new"))
        let starts: [[AppRoute]] = [
            [.newSession], [.newTopic], [.replaceMain(topic)],
            [old, .topicTree(topic), .replaceMain(topic)],
        ]
        for start in starts {
            let tabs = UIViewController()
            let stack = UINavigationController(rootViewController: tabs)
            let guide = CoverGuide()
            guide.lead(stack)
            guide.wanted = start
            guide.follow()
            let composer = try XCTUnwrap(stack.topViewController)
            var updated: [AppRoute] = []
            guide.updatePage = { page, route in
                XCTAssertTrue(page === composer)
                updated.append(route)
            }
            guide.wanted = [created]
            guide.follow()
            XCTAssertEqual(updated, [created])
            XCTAssertTrue(stack.topViewController === composer, "\(start)")
            XCTAssertEqual(guide.shown, [created])
            XCTAssertEqual(stack.viewControllers, [tabs, composer])
            guide.wanted = []
            guide.follow()
            XCTAssertEqual(stack.viewControllers, [tabs])
        }
    }

    /// A notification can open its page while a finger takes the one on screen away: only the latter leaves the path.
    func testPageOpenedDuringASwipeStays() {
        let stack = UINavigationController(rootViewController: UIViewController())
        let guide = CoverGuide()
        guide.lead(stack)
        let opened = AppRoute.session(ScopedSessionID(domainID: "d0", sessionID: "s"))
        var path: [AppRoute] = [.newSession]
        guide.wentBack = { left in path.removeSubrange(left.clamped(to: path.indices)) }
        guide.wanted = path
        guide.follow()
        XCTAssertEqual(stack.viewControllers.count, 2)

        path.append(opened)
        guide.wanted = path
        stack.viewControllers.removeLast()
        guide.navigationController(stack, didShow: stack.viewControllers[0], animated: true)
        XCTAssertEqual(path, [opened])
        guide.follow()
        XCTAssertEqual(stack.viewControllers.count, 2)
        XCTAssertEqual(guide.shown, [opened])
    }

    /// A page the session opened goes back to the session: only from there does a swipe lead to the tabs.
    private func checkBackSwipe(of stack: UINavigationController) throws {
        let session = try XCTUnwrap(stack.topViewController)
        let inner = try XCTUnwrap(first(UINavigationController.self, in: session))
        for swipe in [stack.interactivePopGestureRecognizer, stack.interactiveContentPopGestureRecognizer] {
            let swipe = try XCTUnwrap(swipe)
            XCTAssertEqual(swipe.delegate?.gestureRecognizerShouldBegin?(swipe), true)
            inner.pushViewController(UIViewController(), animated: false)
            XCTAssertEqual(swipe.delegate?.gestureRecognizerShouldBegin?(swipe), false)
            inner.popViewController(animated: false)
        }
    }

    private func makeCoordinator() throws -> (AppCoordinator, ScopedSessionID) {
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "default", withExtension: "json"))
        let fixture = try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: url))
        let domains = try (0..<2).map { index in
            let fingerprint = try XCTUnwrap(Fingerprint(digest: Data((0..<32).map { UInt8($0 + index) })))
            let record = DomainRecord(id: "d\(index)", name: "D\(index)", addresses: [], fingerprint: fingerprint)
            let domain = DomainModel(record: record, now: { Date(timeIntervalSince1970: 0) })
            domain.apply(.stateChanged(.connected))
            domain.replaceDevices(fixture.devices, cursor: nil)
            domain.replaceSessions(fixture.sessions, cursor: nil)
            return domain
        }
        let session = try XCTUnwrap(fixture.sessions.first { $0.archivedAt == nil })
        let coordinator = AppCoordinator(
            appStore: AppStore(domains: domains), credentialStore: InMemoryCredentialStore(),
            configStore: .inMemory(), wsTransport: URLSessionWebSocketTransport())
        return (coordinator, ScopedSessionID(domainID: "d0", sessionID: session.summary.id))
    }

    private func first<Controller: UIViewController>(_ type: Controller.Type, in root: UIViewController) -> Controller?
    {
        if let match = root as? Controller { return match }
        return root.children.lazy.compactMap { self.first(type, in: $0) }.first
    }

    private func first<Match: UIView>(_ type: Match.Type, in root: UIView) -> Match? {
        if let match = root as? Match { return match }
        return root.subviews.lazy.compactMap { self.first(type, in: $0) }.first
    }

    private func shownX(_ view: UIView, in window: UIWindow) -> CGFloat {
        let layer = view.layer.presentation() ?? view.layer
        return layer.convert(layer.bounds, to: window.layer.presentation() ?? window.layer).minX
    }

    private func shownOpacity(_ view: UIView) -> Float {
        sequence(first: view, next: \.superview).reduce(1) { opacity, view in
            view.isHidden ? 0 : opacity * (view.layer.presentation() ?? view.layer).opacity
        }
    }

    /// Looks once in every frame the screen shows.
    @MainActor
    private final class Screen: NSObject {
        private var link: CADisplayLink?
        private var waiting: CheckedContinuation<Void, Never>?

        override init() {
            super.init()
            link = CADisplayLink(target: self, selector: #selector(shown))
            link?.add(to: .main, forMode: .common)
        }

        func stop() { link?.invalidate() }

        func first<Value>(_ look: () -> Value?) async throws -> Value {
            for _ in 0..<1200 {
                if let value = look() { return value }
                await withCheckedContinuation { waiting = $0 }
            }
            return try XCTUnwrap(look())
        }

        @objc private func shown() {
            waiting?.resume()
            waiting = nil
        }
    }
}
