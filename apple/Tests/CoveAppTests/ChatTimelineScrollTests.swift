import CoveKit
import SwiftUI
import UIKit
import XCTest

@testable import Cove
@testable import CoveKit

/// Hosted scroll geometry checks for `ChatTimelineView` (`design/components.md` §6).
@MainActor
final class ChatTimelineScrollTests: XCTestCase {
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

    func testOffsetPastEndRecoversToShowLastRowWithoutDrag() throws {
        let model = try makeDetailModel()
        model.isSubscribing = true

        let window = try hostTimeline(model: model)
        defer { window.isHidden = true }

        // Wait for the loading-bars scroll view to lay out before history arrives.
        waitUntil("initial loading layout") {
            window.layoutIfNeeded()
            return self.timelineScrollView(in: window) != nil
        }

        let turns = (0..<18).map { index in
            makeTurn(
                index,
                replyParagraphs: index.isMultiple(of: 2) ? 18 : 1,
                replyPrefix: "Reply \(index)"
            )
        }
        model.turns = turns
        model.isSubscribing = false

        // Wait until the rebuilt scroll view has laid out with history and landed at the bottom.
        waitUntil("history laid out at bottom", timeout: 10) {
            window.layoutIfNeeded()
            guard let scrollView = self.timelineScrollView(in: window),
                scrollView.contentSize.height > scrollView.bounds.height
            else { return false }
            let (_, bottom, _) = self.visibleRange(of: scrollView)
            return bottom >= scrollView.contentSize.height - CoveTheme.Space.s2
                && bottom <= scrollView.contentSize.height + CoveTheme.Space.s1
        }

        // Flush pending main-actor tasks so initial landing has completed before perturbing the offset.
        flushMainQueue(in: window)

        let scrollView = try XCTUnwrap(timelineScrollView(in: window), "Missing timeline UIScrollView")
        let initialContentHeight = scrollView.contentSize.height
        XCTAssertGreaterThan(initialContentHeight, scrollView.bounds.height)

        // Force the underlying UIScrollView completely past its content, simulating an estimate shrink.
        let pastEndY = initialContentHeight + 200
        scrollView.setContentOffset(CGPoint(x: 0, y: pastEndY), animated: false)
        let (perturbedTop, _, _) = visibleRange(of: scrollView)
        XCTAssertGreaterThanOrEqual(
            perturbedTop, initialContentHeight,
            "Expected test perturbation to place visible range past content"
        )
        window.layoutIfNeeded()

        // Without any user drag, the timeline must self-heal back onto the bottom showing the last row.
        waitUntil("scroll view recovers from blank past-end offset", timeout: 5) {
            window.layoutIfNeeded()
            guard let current = self.timelineScrollView(in: window) else { return false }
            let (top, bottom, _) = self.visibleRange(of: current)
            return top < current.contentSize.height - CoveTheme.Space.s2
                && bottom >= current.contentSize.height - CoveTheme.Space.s2
                && bottom <= current.contentSize.height + CoveTheme.Space.s1
        }

        let recovered = try XCTUnwrap(timelineScrollView(in: window))
        let (visibleTop, visibleBottom, viewportHeight) = visibleRange(of: recovered)
        XCTAssertGreaterThan(viewportHeight, 0)
        XCTAssertLessThan(visibleTop, recovered.contentSize.height)
        XCTAssertGreaterThanOrEqual(visibleBottom, recovered.contentSize.height - CoveTheme.Space.s2)
        XCTAssertLessThanOrEqual(visibleBottom, recovered.contentSize.height + CoveTheme.Space.s1)

        // Confirm the visible viewport actually renders the last row's content (not a blank background).
        let visibleViewportInWindow = visibleViewportFrame(of: recovered, in: window)
        XCTAssertTrue(
            viewportHasRenderedContent(in: window, rect: visibleViewportInWindow),
            "Expected non-blank rendered pixels in \(visibleViewportInWindow) after recovery"
        )
    }

    func testShortConversationStaysTopAligned() throws {
        let model = try makeDetailModel()
        model.isSubscribing = true

        let window = try hostTimeline(model: model)
        defer { window.isHidden = true }

        model.turns = [makeTurn(0, replyParagraphs: 1, replyPrefix: "Short reply")]
        model.isSubscribing = false

        waitUntil("short conversation laid out", timeout: 10) {
            window.layoutIfNeeded()
            guard let scrollView = self.timelineScrollView(in: window) else { return false }
            return scrollView.contentSize.height > 20
                && scrollView.contentSize.height < self.visibleRange(of: scrollView).viewport
        }

        flushMainQueue(in: window)

        let scrollView = try XCTUnwrap(timelineScrollView(in: window))
        let (visibleTop, _, viewportHeight) = visibleRange(of: scrollView)
        XCTAssertLessThan(scrollView.contentSize.height, viewportHeight)
        XCTAssertLessThanOrEqual(abs(visibleTop), 2, "Short conversation should remain top-aligned, got \(visibleTop)")
    }

    /// The owner's screenshot (iOS 26, 0.1.9): a short conversation opened with its column 16 pt to the left and its
    /// top under the title bar, every row still on screen, and stayed there until dragged.
    func testShortConversationKnockedSidewaysAndUnderTheBarComesBack() throws {
        let model = try makeDetailModel()
        model.isSubscribing = true

        let window = try hostTimeline(model: model)
        defer { window.isHidden = true }

        model.turns = [makeTurn(0, replyParagraphs: 1, replyPrefix: "Short reply")]
        model.isSubscribing = false

        waitUntil("short conversation laid out", timeout: 10) {
            window.layoutIfNeeded()
            guard let scrollView = self.timelineScrollView(in: window) else { return false }
            return scrollView.contentSize.height > 20
                && scrollView.contentSize.height < self.visibleRange(of: scrollView).viewport
        }
        flushMainQueue(in: window)

        let scrollView = try XCTUnwrap(timelineScrollView(in: window))
        XCTAssertLessThanOrEqual(scrollView.contentSize.width, scrollView.bounds.width + 1)
        scrollView.setContentOffset(CGPoint(x: CoveTheme.Space.s2, y: 0), animated: false)
        XCTAssertGreaterThan(visibleRange(of: scrollView).top, CoveTheme.Space.s2)
        window.layoutIfNeeded()

        waitUntil("short conversation back at its top and leading edge", timeout: 5) {
            window.layoutIfNeeded()
            guard let current = self.timelineScrollView(in: window) else { return false }
            return abs(self.visibleRange(of: current).top) <= 2
                && abs(current.contentOffset.x + current.adjustedContentInset.left) <= 2
        }
        let recovered = try XCTUnwrap(timelineScrollView(in: window))
        XCTAssertLessThanOrEqual(abs(visibleRange(of: recovered).top), 2)
        XCTAssertLessThanOrEqual(abs(recovered.contentOffset.x + recovered.adjustedContentInset.left), 2)
    }

    func testSavedReadingPositionIsNotPulledToBottomAndStillClampsIfOffContent() throws {
        let model = try makeDetailModel()
        model.readingPosition = SessionReadingPosition(
            rowID: "turn-turn2", offset: 12, followsBottom: false, turnPosition: 2
        )
        model.isSubscribing = true

        let window = try hostTimeline(model: model)
        defer { window.isHidden = true }

        let turns = (0..<30).map { index in
            makeTurn(index, replyParagraphs: index.isMultiple(of: 2) ? 14 : 2, replyPrefix: "Reply \(index)")
        }
        model.turns = turns
        model.isSubscribing = false

        waitUntil("saved reading position restored above bottom", timeout: 10) {
            window.layoutIfNeeded()
            guard let scrollView = self.timelineScrollView(in: window),
                scrollView.contentSize.height > scrollView.bounds.height * 2
            else { return false }
            let (top, bottom, _) = self.visibleRange(of: scrollView)
            return top >= 0 && bottom < scrollView.contentSize.height - 500
        }

        flushMainQueue(in: window)

        let scrollView = try XCTUnwrap(timelineScrollView(in: window))
        let (_, restoredBottom, _) = visibleRange(of: scrollView)
        XCTAssertLessThan(
            restoredBottom, scrollView.contentSize.height - 500,
            "Initial landing must not override a restored reading position"
        )

        // Even with followsLatest == false, forcing the offset completely past content must clamp back onto content.
        let pastEndY = scrollView.contentSize.height + 200
        scrollView.setContentOffset(CGPoint(x: 0, y: pastEndY), animated: false)
        window.layoutIfNeeded()

        waitUntil("non-following past-end offset clamps back into content", timeout: 5) {
            window.layoutIfNeeded()
            guard let current = self.timelineScrollView(in: window) else { return false }
            let (top, bottom, _) = self.visibleRange(of: current)
            return top < current.contentSize.height - CoveTheme.Space.s2
                && bottom <= current.contentSize.height + CoveTheme.Space.s1
        }

        let clamped = try XCTUnwrap(timelineScrollView(in: window))
        let clampedViewportInWindow = visibleViewportFrame(of: clamped, in: window)
        XCTAssertTrue(
            viewportHasRenderedContent(in: window, rect: clampedViewportInWindow),
            "Expected non-blank rendered pixels after clamping into content"
        )
    }

    private func hostTimeline(model: SessionDetailModel) throws -> UIWindow {
        let background = BackgroundModel(session: model)
        let root = NavigationStack(path: .constant([true])) {
            Color.clear
                .navigationDestination(for: Bool.self) { _ in
                    ChatTimelineView(
                        model: model,
                        onOpenReader: { _ in },
                        onOpenAttachment: { _ in },
                        onOpenSession: { _ in },
                        onOpenTask: { _ in }
                    )
                    .safeAreaInset(edge: .bottom, spacing: 0) {
                        Color.clear.frame(height: CoveTheme.Size.composerLine + CoveTheme.Space.s2)
                    }
                    .environment(background)
                    .environment(AttachmentThumbnails())
                    .navigationTitle(Text(verbatim: "Test"))
                    .navigationBarTitleDisplayMode(.inline)
                }
        }
        .dynamicTypeSize(.large)

        let host = UIHostingController(rootView: root)
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.overrideUserInterfaceStyle = .dark
        window.rootViewController = host
        window.makeKeyAndVisible()
        window.layoutIfNeeded()
        return window
    }

    private func makeDetailModel() throws -> SessionDetailModel {
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "default", withExtension: "json"))
        let raw = try Data(contentsOf: url)
        let fixture = try JSONDecoder().decode(Fixture.self, from: raw)
        let session = try XCTUnwrap(fixture.sessions.first)
        let fingerprint = try XCTUnwrap(Fingerprint(digest: Data(0..<32)))
        let record = DomainRecord(id: "test", name: "Test", addresses: [], fingerprint: fingerprint)
        let domain = DomainModel(record: record, now: { Date(timeIntervalSince1970: 0) })
        domain.apply(.stateChanged(.connected))
        domain.replaceDevices(fixture.devices, cursor: nil)
        domain.replaceSessions([session], cursor: nil)

        let client = DomainClient(
            domain: record, credential: nil, clientVersion: "0.0.0", transport: InertTransport(), onEvent: { _ in })
        let scopedID = ScopedSessionID(domainID: domain.id, sessionID: session.summary.id)
        return SessionDetailModel(scopedID: scopedID, client: client, domainModel: domain)
    }

    private func makeTurn(_ index: Int, replyParagraphs: Int, replyPrefix: String) -> TimelineTurn {
        var items: [TimelineItem] = [
            .userMessage(
                id: "u\(index)",
                text: "Message \(index)",
                origin: .you(deviceName: nil),
                attachments: [],
                timestampISO: "2026-12-18T00:00:00.000Z"
            )
        ]
        for step in 0..<6 {
            items.append(
                .toolCall(
                    TimelineToolCall(
                        id: "t\(index)-\(step)",
                        callID: "c\(index)-\(step)",
                        kind: step.isMultiple(of: 2) ? .execute : .read,
                        title: "Sources/File\(step).swift",
                        status: .completed,
                        durationMs: 250
                    )
                )
            )
        }
        let body =
            replyParagraphs > 0
            ? String(
                repeating: "Paragraph of reply text that wraps across several lines in the conversation timeline. ",
                count: replyParagraphs)
            : "Short."
        items.append(.agentMessage(id: "a\(index)", text: "\(replyPrefix)\n\n\(body)", isStreaming: false))
        return TimelineTurn(
            id: "turn\(index)",
            position: index,
            status: .completed,
            startedAtISO: "2026-12-18T00:00:00.000Z",
            endedAtISO: "2026-12-18T00:00:10.000Z",
            durationSeconds: 10,
            items: items,
            hasUserMessage: true
        )
    }

    private func timelineScrollView(in root: UIView) -> UIScrollView? {
        allScrollViews(in: root)
            .filter { $0.bounds.width > 200 && $0.bounds.height > 200 }
            .max(by: { $0.contentSize.height < $1.contentSize.height })
    }

    private func allScrollViews(in root: UIView) -> [UIScrollView] {
        var result: [UIScrollView] = []
        if let scrollView = root as? UIScrollView { result.append(scrollView) }
        for child in root.subviews { result.append(contentsOf: allScrollViews(in: child)) }
        return result
    }

    private func visibleRange(of scrollView: UIScrollView) -> (top: CGFloat, bottom: CGFloat, viewport: CGFloat) {
        let insets = scrollView.adjustedContentInset
        let top = scrollView.contentOffset.y + insets.top
        let viewport = scrollView.bounds.height - insets.top - insets.bottom
        return (top, top + viewport, viewport)
    }

    private func visibleViewportFrame(of scrollView: UIScrollView, in window: UIWindow) -> CGRect {
        let insets = scrollView.adjustedContentInset
        let insetBounds = CGRect(
            x: scrollView.bounds.minX + insets.left,
            y: scrollView.bounds.minY + insets.top,
            width: scrollView.bounds.width - insets.left - insets.right,
            height: scrollView.bounds.height - insets.top - insets.bottom
        )
        return scrollView.convert(insetBounds, to: window)
    }

    private func viewportHasRenderedContent(in window: UIWindow, rect: CGRect) -> Bool {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let image = UIGraphicsImageRenderer(bounds: window.bounds, format: format).image { _ in
            window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
        }
        guard let cgImage = image.cgImage else { return false }
        let clipped = rect.integral.intersection(CGRect(x: 0, y: 0, width: cgImage.width, height: cgImage.height))
        guard !clipped.isEmpty, let cropped = cgImage.cropping(to: clipped) else { return false }
        let width = cropped.width
        let height = cropped.height
        var pixels = [UInt8](repeating: 0, count: width * height * 4)
        guard
            let context = CGContext(
                data: &pixels,
                width: width,
                height: height,
                bitsPerComponent: 8,
                bytesPerRow: width * 4,
                space: CGColorSpaceCreateDeviceRGB(),
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
            )
        else { return false }
        context.draw(cropped, in: CGRect(x: 0, y: 0, width: width, height: height))
        let baseR = pixels[0]
        let baseG = pixels[1]
        let baseB = pixels[2]
        var differing = 0
        for index in stride(from: 0, to: pixels.count, by: 4) {
            let dr = abs(Int(pixels[index]) - Int(baseR))
            let dg = abs(Int(pixels[index + 1]) - Int(baseG))
            let db = abs(Int(pixels[index + 2]) - Int(baseB))
            if dr + dg + db > 18 {
                differing += 1
                if differing >= 64 { return true }
            }
        }
        return false
    }

    private func waitUntil(_ description: String, timeout: TimeInterval = 5, predicate: @escaping @MainActor () -> Bool)
    {
        let matched = expectation(
            for: NSPredicate { _, _ in
                MainActor.assumeIsolated { predicate() }
            },
            evaluatedWith: nil
        )
        wait(for: [matched], timeout: timeout)
    }

    private func flushMainQueue(in window: UIWindow, rounds: Int = 4) {
        let flushed = expectation(description: "flush main queue")
        func step(_ remaining: Int) {
            DispatchQueue.main.async {
                window.layoutIfNeeded()
                if remaining <= 1 {
                    flushed.fulfill()
                } else {
                    step(remaining - 1)
                }
            }
        }
        step(rounds)
        wait(for: [flushed], timeout: 5)
    }
}
