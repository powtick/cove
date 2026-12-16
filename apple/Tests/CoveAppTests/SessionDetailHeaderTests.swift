import CoveKit
import SwiftUI
import UIKit
import XCTest

@testable import Cove

/// Host layout checks for the session page navigation bar (`design/components.md` §5,
/// `design/foundations.md` §Truncation).
@MainActor
final class SessionDetailHeaderTests: XCTestCase {
    private struct Fixture: Decodable {
        let sessions: [CoveSession]
        let devices: [Device]
    }

    private struct InertTransport: WebSocketTransport {
        func connect(url: URL, bearerToken: String, pinnedFingerprint: Fingerprint) async throws
            -> any WebSocketConnection
        {
            throw CancellationError()
        }
    }

    func testLongTitleStaysBetweenBackAndFilesButtonsOnOneLine() throws {
        // design-lint: allow H14 CJK test data
        let longTitle = "【自动化任务 Trigger】这是从 herdr 搬过来的会话：原来的 Claude Code 会话完整标题用于验证单行末尾截断"
        let longBranch = "feature/long-worktree-branch-name-that-must-truncate-in-the-middle"
        let longDevice = "macbook-pro-16-office-workstation-devbox-01"

        let (coordinator, model) = try makeDetailModel(title: longTitle, branch: longBranch, deviceName: longDevice)
        let root = NavigationStack(path: .constant([true])) {
            Color.clear
                .navigationDestination(for: Bool.self) { _ in
                    SessionDetailView(
                        coordinator: coordinator,
                        model: model,
                        background: BackgroundModel(session: model),
                        isSelected: true,
                        onOpenSession: { _ in },
                        onNewSessionHere: {},
                        onOpenTask: { _ in }
                    )
                }
        }
        .dynamicTypeSize(.large)

        let host = UIHostingController(rootView: root)
        let window = try testWindow()
        window.overrideUserInterfaceStyle = .light
        window.rootViewController = host
        window.isHidden = false
        defer { window.isHidden = true }
        window.layoutIfNeeded()

        let navBar = try XCTUnwrap(findView(ofType: UINavigationBar.self, in: host.view), "Missing UINavigationBar")
        let appeared = expectation(
            for: NSPredicate { _, _ in
                MainActor.assumeIsolated {
                    window.layoutIfNeeded()
                    return navBar.bounds.width > 0
                        && self.elementFrame(identifier: "session-title", in: navBar) != nil
                        && self.elementFrame(identifier: "session-subtitle", in: navBar) != nil
                        && self.elementFrame(identifier: "session-files", in: navBar) != nil
                }
            },
            evaluatedWith: nil
        )
        wait(for: [appeared], timeout: 5)

        // Flush `onGeometryChange` -> `@State pageWidth` -> capped relayout before reading final frames.
        let relaidOut = expectation(description: "Navigation bar relayout after page width measurement")
        DispatchQueue.main.async {
            window.layoutIfNeeded()
            DispatchQueue.main.async {
                window.layoutIfNeeded()
                relaidOut.fulfill()
            }
        }
        wait(for: [relaidOut], timeout: 5)

        let barBounds = navBar.bounds
        let titleFrame = try XCTUnwrap(
            elementFrame(identifier: "session-title", in: navBar), "Missing session-title in navigation bar")
        let subtitleFrame = try XCTUnwrap(
            elementFrame(identifier: "session-subtitle", in: navBar), "Missing session-subtitle in navigation bar")
        let filesFrame = try XCTUnwrap(
            elementFrame(identifier: "session-files", in: navBar), "Missing session-files in navigation bar")

        let headlineHeight = UIFont.preferredFont(forTextStyle: .headline).lineHeight
        XCTAssertGreaterThanOrEqual(
            titleFrame.minX, barBounds.minX + CoveTheme.Size.hit,
            "Title \(titleFrame) overlaps the leading back button in \(barBounds)")
        XCTAssertLessThanOrEqual(
            titleFrame.maxX, filesFrame.minX + 1,
            "Title \(titleFrame) overlaps the trailing Files button \(filesFrame)")
        XCTAssertLessThanOrEqual(
            titleFrame.width, barBounds.width - 2 * CoveTheme.Size.hit,
            "Title width \(titleFrame.width) exceeds space between bar controls in \(barBounds)")
        XCTAssertLessThanOrEqual(
            titleFrame.height, max(headlineHeight * 1.6, CoveTheme.Size.mark + CoveTheme.Space.s1),
            "Title wrapped beyond one line: \(titleFrame)")

        let footnoteHeight = UIFont.preferredFont(forTextStyle: .footnote).lineHeight
        XCTAssertGreaterThanOrEqual(subtitleFrame.minX, barBounds.minX + CoveTheme.Size.hit)
        XCTAssertLessThanOrEqual(subtitleFrame.maxX, filesFrame.minX + 1)
        XCTAssertLessThanOrEqual(subtitleFrame.width, barBounds.width - 2 * CoveTheme.Size.hit)
        XCTAssertLessThanOrEqual(subtitleFrame.height, footnoteHeight * 1.6)
    }

    func testSubtitleStaysWithinNarrowBudgetOnOneLine() throws {
        let cap: CGFloat = 180
        let view = SessionTitleSubtitle(
            branch: "feature/very-long-branch-name-that-should-middle-truncate",
            device: "macbook-pro-16-office-workstation-devbox-01"
        )
        .capped(.horizontal, at: cap)
        .dynamicTypeSize(.large)

        let host = UIHostingController(rootView: view)
        let window = try testWindow()
        window.rootViewController = host
        window.isHidden = false
        defer { window.isHidden = true }
        host.view.layoutIfNeeded()

        let size = host.sizeThatFits(in: CGSize(width: 400, height: 200))
        let footnoteHeight = UIFont.preferredFont(forTextStyle: .footnote).lineHeight
        XCTAssertLessThanOrEqual(size.width, cap + 1)
        XCTAssertGreaterThan(size.width, 0)
        XCTAssertLessThanOrEqual(size.height, footnoteHeight * 1.6)
    }

    private func makeDetailModel(title: String, branch: String, deviceName: String) throws -> (
        AppCoordinator, SessionDetailModel
    ) {
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "default", withExtension: "json"))
        let raw = try Data(contentsOf: url)
        var json = try XCTUnwrap(JSONSerialization.jsonObject(with: raw) as? [String: Any])
        var devices = try XCTUnwrap(json["devices"] as? [[String: Any]])
        var sessions = try XCTUnwrap(json["sessions"] as? [[String: Any]])
        guard !sessions.isEmpty else { throw XCTSkip("Fixture has no sessions") }

        var first = sessions[0]
        var summary = try XCTUnwrap(first["summary"] as? [String: Any])
        summary["title"] = title
        if var workspace = summary["workspace"] as? [String: Any] {
            workspace["branch"] = branch
            summary["workspace"] = workspace
        }
        first["summary"] = summary
        if var worktree = first["worktree"] as? [String: Any] {
            worktree["branch"] = branch
            first["worktree"] = worktree
        }
        first["archived_at"] = nil
        sessions[0] = first
        if let deviceID = first["device"] as? String,
            let index = devices.firstIndex(where: { ($0["id"] as? String) == deviceID })
        {
            devices[index]["name"] = deviceName
        }
        json["devices"] = devices
        json["sessions"] = [first]

        let patched = try JSONSerialization.data(withJSONObject: json)
        let fixture = try JSONDecoder().decode(Fixture.self, from: patched)
        let session = try XCTUnwrap(fixture.sessions.first)
        let fingerprint = try XCTUnwrap(Fingerprint(digest: Data(0..<32)))
        let record = DomainRecord(id: "test", name: "Test", addresses: [], fingerprint: fingerprint)
        let domain = DomainModel(record: record, now: { Date(timeIntervalSince1970: 0) })
        domain.apply(.stateChanged(.connected))
        domain.replaceDevices(fixture.devices, cursor: nil)
        domain.replaceSessions([session], cursor: nil)

        let transport = InertTransport()
        let coordinator = AppCoordinator(
            appStore: AppStore(domains: [domain]), credentialStore: InMemoryCredentialStore(),
            configStore: .inMemory(), wsTransport: transport)
        let client = DomainClient(
            domain: record, credential: nil, clientVersion: "0.0.0", transport: transport, onEvent: { _ in })
        let scopedID = ScopedSessionID(domainID: domain.id, sessionID: session.summary.id)
        let model = SessionDetailModel(scopedID: scopedID, client: client, domainModel: domain)
        return (coordinator, model)
    }

    private func testWindow() throws -> UIWindow {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        return UIWindow(windowScene: scene)
    }

    private func findView<T: UIView>(ofType type: T.Type, in root: UIView) -> T? {
        if let match = root as? T { return match }
        for child in root.subviews {
            if let match = findView(ofType: type, in: child) { return match }
        }
        return nil
    }

    private func elementFrame(identifier: String, in container: UIView) -> CGRect? {
        if let view = findIdentifiedView(identifier, in: container) {
            let rect = view.convert(view.bounds, to: container)
            if !rect.isEmpty { return rect }
        }
        if let element = findIdentifiedAccessibilityElement(identifier, in: container),
            let window = container.window
        {
            let rect = container.convert(element.accessibilityFrame, from: window.screen.coordinateSpace)
            if !rect.isEmpty { return rect }
        }
        return nil
    }

    private func findIdentifiedView(_ identifier: String, in root: UIView) -> UIView? {
        if root.accessibilityIdentifier == identifier { return root }
        for child in root.subviews {
            if let match = findIdentifiedView(identifier, in: child) { return match }
        }
        return nil
    }

    private func findIdentifiedAccessibilityElement(_ identifier: String, in root: UIView) -> UIAccessibilityElement? {
        if let elements = root.accessibilityElements {
            for case let element as UIAccessibilityElement in elements
            where element.accessibilityIdentifier == identifier {
                return element
            }
        }
        for child in root.subviews {
            if let match = findIdentifiedAccessibilityElement(identifier, in: child) { return match }
        }
        return nil
    }
}
