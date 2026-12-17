import CoveKit
import SwiftUI
import XCTest

@testable import Cove

/// A long run stays cheap to update. In 0.1.6 every call of a running turn was its own row, rebuilt and compared on
/// each streamed event, and a turn of a few thousand steps hung the main thread past the 10-second watchdog.
@MainActor
final class TurnStepsUpdateTests: XCTestCase {
    private let count = 1500
    /// Non-ASCII titles take Swift's slow string comparison, as Chinese titles did in the crash.
    private let cjk = "\u{4F1A}\u{8BDD}\u{89C6}\u{56FE}"

    private func steps(revision: Int) -> [TurnStep] {
        (0..<count).map { i in
            let last = i == count - 1
            return .tool(
                TimelineToolCall(
                    id: "t\(i)", callID: "c\(i)", kind: i.isMultiple(of: 3) ? .execute : .read,
                    title: last ? "bun test \(cjk) \(revision)" : "Sources/\(cjk)\(i)/\(cjk)\(i).swift",
                    status: last ? .running : .completed, startedAtISO: "2026-12-18T00:00:00.000Z",
                    durationMs: last ? nil : 1200 + i))
        }
    }

    private func view(revision: Int, open: Bool) -> some View {
        TurnStepsView(
            turnID: "turn",
            blocks: TurnBlock.blocks(of: steps(revision: revision), lastItemID: "t\(count - 1)"),
            showsDuration: false, isLive: true, durationSeconds: nil,
            expandedTurns: .constant([]), expandedSteps: .constant(open ? ["group-t0"] : []),
            onOpenToolReader: { _ in }, onOpenSession: { _ in })
    }

    private func host(_ root: some View) throws -> UIHostingController<AnyView> {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        let host = UIHostingController(rootView: AnyView(root))
        window.rootViewController = host
        window.makeKeyAndVisible()
        host.view.layoutIfNeeded()
        return host
    }

    func testAClosedGroupBuildsOnlyItsLine() throws {
        let host = try host(view(revision: 0, open: false))
        let height = host.sizeThatFits(in: CGSize(width: 390, height: CGFloat.infinity)).height
        // One process group line plus the window's safe area, not 1,500 rows of 44 pt.
        XCTAssertLessThan(height, CoveTheme.Size.hit * 10)
    }

    func testStreamingIntoAnOpenGroupStaysBounded() throws {
        let host = try host(view(revision: 0, open: true))
        let updates = 5
        let elapsed = ContinuousClock().measure {
            for revision in 1...updates {
                host.rootView = AnyView(view(revision: revision, open: true))
                host.view.setNeedsLayout()
                host.view.layoutIfNeeded()
                CATransaction.flush()
            }
        }
        // About 0.3 s per update for 1,500 open rows on the simulator; far above that means rows got expensive again.
        XCTAssertLessThan(elapsed / updates, .seconds(1))
    }
}
