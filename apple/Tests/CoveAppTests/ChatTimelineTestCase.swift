import CoveKit
import SwiftUI
import UIKit
import XCTest

@testable import Cove
@testable import CoveKit

/// Hosts `ChatTimelineView` in a real window, builds conversations for it, and reads what its scroll view shows
/// (`design/components.md` §6).
@MainActor
class ChatTimelineTestCase: XCTestCase {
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

    /// Extra height under the bottom area, standing in for the keyboard.
    @Observable final class BottomExtra {
        var height: CGFloat = 0
    }

    func hostTimeline(
        model: SessionDetailModel, bottomExtra: BottomExtra = BottomExtra(),
        scroll: TimelineListScroll = TimelineListScroll(), reveal: StepReveal = StepReveal(), answered: Bool = true
    ) throws -> UIWindow {
        // A finished answer this device has shown before opens where it was left, or at its end.
        if answered, let last = model.turns.last { model.shownAnswer = last.id }
        let background = BackgroundModel(session: model)
        let root = NavigationStack(path: .constant([true])) {
            Color.clear
                .navigationDestination(for: Bool.self) { _ in
                    ChatTimelineView(
                        model: model,
                        onOpenReader: { _ in },
                        onOpenAttachment: { _ in },
                        onOpenSession: { _ in },
                        onOpenTask: { _ in }, scroll: scroll, stepReveal: reveal
                    )
                    .safeAreaInset(edge: .bottom, spacing: 0) {
                        Color.clear.frame(height: CoveTheme.Size.composerLine + CoveTheme.Space.s2 + bottomExtra.height)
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

    func makeDetailModel(now: Date = Date(timeIntervalSince1970: 0)) throws -> SessionDetailModel {
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "default", withExtension: "json"))
        let raw = try Data(contentsOf: url)
        let fixture = try JSONDecoder().decode(Fixture.self, from: raw)
        let session = try XCTUnwrap(fixture.sessions.first)
        let fingerprint = try XCTUnwrap(Fingerprint(digest: Data(0..<32)))
        let record = DomainRecord(id: "test", name: "Test", addresses: [], fingerprint: fingerprint)
        let domain = DomainModel(record: record, now: { now })
        domain.apply(.stateChanged(.connected))
        domain.replaceDevices(fixture.devices, cursor: nil)
        domain.replaceSessions([session], cursor: nil)

        let client = DomainClient(
            domain: record, credential: nil, clientVersion: "0.0.0", transport: InertTransport(), onEvent: { _ in })
        let scopedID = ScopedSessionID(domainID: domain.id, sessionID: session.summary.id)
        return SessionDetailModel(scopedID: scopedID, client: client, domainModel: domain)
    }

    func makeTurn(_ index: Int, replyParagraphs: Int, replyPrefix: String, after extra: [TimelineItem] = [])
        -> TimelineTurn
    {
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
            items: items + extra,
            hasUserMessage: true
        )
    }

    func timelineScrollView(in root: UIView) -> UIScrollView? {
        allScrollViews(in: root)
            .filter { $0.bounds.width > 200 && $0.bounds.height > 200 }
            .max(by: { $0.contentSize.height < $1.contentSize.height })
    }

    func allScrollViews(in root: UIView) -> [UIScrollView] {
        var result: [UIScrollView] = []
        if let scrollView = root as? UIScrollView { result.append(scrollView) }
        for child in root.subviews { result.append(contentsOf: allScrollViews(in: child)) }
        return result
    }

    func visibleRange(of scrollView: UIScrollView) -> (top: CGFloat, bottom: CGFloat, viewport: CGFloat) {
        let insets = scrollView.adjustedContentInset
        let top = scrollView.contentOffset.y + insets.top
        let viewport = scrollView.bounds.height - insets.top - insets.bottom
        return (top, top + viewport, viewport)
    }

    func visibleViewportFrame(of scrollView: UIScrollView, in window: UIWindow) -> CGRect {
        let insets = scrollView.adjustedContentInset
        let insetBounds = CGRect(
            x: scrollView.bounds.minX + insets.left,
            y: scrollView.bounds.minY + insets.top,
            width: scrollView.bounds.width - insets.left - insets.right,
            height: scrollView.bounds.height - insets.top - insets.bottom
        )
        return scrollView.convert(insetBounds, to: window)
    }

    func viewportHasRenderedContent(in window: UIWindow, rect: CGRect) -> Bool {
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

    func waitUntil(_ description: String, timeout: TimeInterval = 5, predicate: @escaping @MainActor () -> Bool) {
        let matched = expectation(
            for: NSPredicate { _, _ in
                MainActor.assumeIsolated { predicate() }
            },
            evaluatedWith: nil
        )
        matched.expectationDescription = description
        wait(for: [matched], timeout: timeout)
    }

    func flushMainQueue(in window: UIWindow, rounds: Int = 4) {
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
