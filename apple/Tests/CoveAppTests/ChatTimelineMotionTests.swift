import CoveKit
import SwiftUI
import UIKit
import XCTest

@testable import Cove
@testable import CoveKit

/// What the conversation shows frame by frame while steps open and close and while its page is pushed
/// (`design/motion.md` “Tool row, thinking expanding / collapsing”, `design/components.md` §6).
@MainActor
final class ChatTimelineMotionTests: ChatTimelineTestCase {
    /// The owner's case: a long last reply read from its top, “Worked for” tapped. Nothing above moves.
    func testOpeningStepsOfATallTurnKeepsEverythingAboveStill() throws {
        try checkToggle(tallLast: true, rowTop: 100, turn: "turn9", closing: false)
    }

    func testOpeningStepsMidConversationKeepsEverythingAboveStill() throws {
        try checkToggle(tallLast: false, rowTop: 360, turn: "turn7", closing: false)
    }

    func testClosingStepsMidConversationKeepsEverythingAboveStill() throws {
        try checkToggle(tallLast: false, rowTop: 360, turn: "turn7", closing: true)
    }

    /// “Details” of an error opens like a step, also where the list follows the end of the conversation.
    func testOpeningErrorDetailsAtTheEndKeepsEverythingAboveStill() throws {
        try checkErrorDetails(turn: 9, rowTop: nil)
    }

    func testOpeningErrorDetailsMidConversationKeepsEverythingAboveStill() throws {
        try checkErrorDetails(turn: 7, rowTop: 200)
    }

    /// Pushing a conversation shows its end in every frame of the push: no frame at the top or in the
    /// middle while the rows are measured.
    func testOpeningAConversationShowsItsEndInEveryFrame() throws {
        let model = try makeDetailModel()
        model.turns = (0..<10).map { makeTurn($0, replyParagraphs: 2, replyPrefix: "Reply \($0)") }
        let shown = try checkPush(model)
        XCTAssertEqual(shown.top, shown.maxTop, accuracy: 1)
    }

    /// A long answer that finished out of sight shows its start, also from the first frame.
    func testOpeningALongAnswerShowsItsStartInEveryFrame() throws {
        let model = try makeDetailModel()
        model.turns = (0..<10).map { makeTurn($0, replyParagraphs: $0 == 9 ? 24 : 2, replyPrefix: "Reply \($0)") }
        let shown = try checkPush(model)
        XCTAssertLessThan(shown.top, shown.maxTop - 100)
    }

    /// A conversation shorter than the screen stays where it starts, below the title.
    func testOpeningAShortConversationHoldsStill() throws {
        let model = try makeDetailModel()
        model.turns = [makeTurn(0, replyParagraphs: 1, replyPrefix: "Reply")]
        let shown = try checkPush(model)
        XCTAssertEqual(shown.maxTop, 0)
    }

    /// Opened from a notification, the page appears once the receipt is in place, not at its top or end first.
    func testOpeningAtANotificationReceiptShowsOnlyThePlacedFrame() throws {
        let model = try makeDetailModel()
        let receipt = TimelineReceipt(
            id: "receipt-a", interactionID: "ask", decision: .denied(reason: nil),
            source: .named("Mac"), timestampISO: "2026-12-18T00:00:00.000Z")
        model.turns = (0..<18).map { makeTurn($0, replyParagraphs: 2, replyPrefix: "Reply \($0)") }
        let body = String(repeating: "A long reply before the receipt. ", count: 130)
        model.turns[5] = TimelineTurn(
            id: "turn5", status: .completed, startedAtISO: "",
            items: [
                .agentMessage(id: "before", text: body, isStreaming: false),
                .receipt(receipt),
                .agentMessage(id: "after", text: body, isStreaming: false),
            ])
        model.locateNotificationReceipt(receipt.id)
        let shown = try checkPush(model)
        XCTAssertLessThan(shown.top, shown.maxTop - 1, "placed away from the end")
    }

    /// Pushes the conversation and watches every frame: the first one shown comes after the placement settled,
    /// and no later frame of the push moves. Returns where it was shown.
    private func checkPush(_ model: SessionDetailModel) throws -> TimelineViewport {
        let path = PushPath()
        let scroll = TimelineListScroll()
        let root = PushHost(path: path) {
            ChatTimelineView(
                model: model, onOpenReader: { _ in }, onOpenAttachment: { _ in }, onOpenSession: { _ in },
                onOpenTask: { _ in }, scroll: scroll
            )
            .safeAreaInset(edge: .bottom, spacing: 0) {
                Color.clear.frame(height: CoveTheme.Size.composerLine + CoveTheme.Space.s2)
            }
            .environment(BackgroundModel(session: model))
            .environment(AttachmentThumbnails())
            .navigationTitle(Text(verbatim: "Test"))
            .navigationBarTitleDisplayMode(.inline)
        }
        let host = UIHostingController(rootView: root)
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = host
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        window.layoutIfNeeded()
        flushMainQueue(in: window)

        path.items = [true]
        var first: TimelineViewport?
        var moved: [String] = []
        sampleFrames(Self.pushFrames) { frame in
            guard let list = self.timelineScrollView(in: window) as? UICollectionView, list.window != nil,
                !list.indexPathsForVisibleItems.isEmpty, self.shownOpacity(of: list) > 0.01
            else { return }
            let viewport = TimelineViewport(list)
            let shown = list.layer.presentation()?.bounds.origin.y ?? list.contentOffset.y
            guard let first else {
                // Shown because the placement settled, not because the wait ran out.
                XCTAssertNil(scroll.target, "shown before the placement settled")
                first = viewport
                return
            }
            if abs(viewport.top - first.top) > 1 || abs(shown - list.contentOffset.y) > 1 {
                moved.append("frame \(frame): top \(Int(viewport.top)) after \(Int(first.top))")
            }
        }
        XCTAssertEqual(moved, [], "the conversation moved after it was shown")
        return try XCTUnwrap(first, "never shown")
    }

    /// Reads `turn` with its top `rowTop` below the list's visible top, toggles its steps through the real path
    /// and watches that turn and the one above it frame by frame.
    private func checkToggle(tallLast: Bool, rowTop: CGFloat, turn: String, closing: Bool) throws {
        let model = try makeDetailModel()
        let scroll = TimelineListScroll()
        let reveal = StepReveal()
        model.turns = (0..<10).map {
            makeTurn($0, replyParagraphs: tallLast && $0 == 9 ? 24 : 2, replyPrefix: "Reply \($0)")
        }
        if closing { model.expandedTurns.insert(turn) }
        let window = try hostTimeline(model: model, scroll: scroll, reveal: reveal)
        defer { window.isHidden = true }
        let list = try XCTUnwrap(timelineScrollView(in: window) as? UICollectionView)
        waitUntil("settled at the end") {
            !scroll.landing && scroll.target == nil && list.contentSize.height > list.bounds.height
                && abs(self.visibleRange(of: list).bottom - list.contentSize.height) < 1
        }
        let index = try XCTUnwrap(Int(turn.dropFirst(4))) + 1
        let toggled = IndexPath(item: index, section: 0)
        // Screens differ in height and column width, and rows off screen only have estimates: read the turn
        // the way a saved line is placed, its top `rowTop` below the visible top.
        scroll.go(to: TimelineListScroll.Target(rowID: "turn-\(turn)", gap: rowTop))
        waitUntil("placed") { scroll.target == nil && list.cellForItem(at: toggled) != nil }
        flushMainQueue(in: window)
        let watched = [IndexPath(item: index - 1, section: 0), toggled]
        func tops() -> [Int] {
            watched.map { path in list.cellForItem(at: path).map { drawnTop(of: $0, in: window) } ?? -9999 }
        }
        let before = tops()
        let shown = list.convert(list.bounds, to: nil)
        XCTAssertTrue(CGFloat(before[1]) > shown.minY && CGFloat(before[1]) < shown.maxY, "toggled turn on screen")
        let expanded = Binding(get: { model.expandedTurns }, set: { model.expandedTurns = $0 })
        reveal.toggle(
            turn, in: expanded, prepare: PrepareStepToggle { scroll.prepareToggle(closing: $0) },
            reduceMotion: false)

        var moved: [String] = []
        sampleFrames(Self.toggleFrames) { frame in
            let now = tops()
            if zip(before, now).contains(where: { abs($0 - $1) > 1 }) { moved.append("frame \(frame): \(now)") }
        }
        XCTAssertEqual(model.expandedTurns.contains(turn), !closing)
        XCTAssertEqual(moved, [], "rows at and above the toggled steps moved from \(before)")
    }

    /// Presses “Details” on the error card of `turn`, at the end of the conversation or with that turn's top
    /// `rowTop` below the list's visible top, and watches that turn and the one above it frame by frame.
    private func checkErrorDetails(turn: Int, rowTop: CGFloat?) throws {
        try setAccessibilityAutomation(true)
        defer { try? setAccessibilityAutomation(false) }
        let model = try makeDetailModel()
        let scroll = TimelineListScroll()
        let message = String(repeating: "The provider refused the request and said why. ", count: 8)
        let error = TimelineItem.error(id: "error", name: "api_error", message: message)
        model.turns = (0..<10).map {
            makeTurn($0, replyParagraphs: 2, replyPrefix: "Reply \($0)", after: $0 == turn ? [error] : [])
        }
        let window = try hostTimeline(model: model, scroll: scroll)
        defer { window.isHidden = true }
        let list = try XCTUnwrap(timelineScrollView(in: window) as? UICollectionView)
        waitUntil("settled at the end") {
            !scroll.landing && scroll.target == nil && list.contentSize.height > list.bounds.height
                && abs(self.visibleRange(of: list).bottom - list.contentSize.height) < 1
        }
        let failed = IndexPath(item: turn + 1, section: 0)
        if let rowTop {
            scroll.go(to: TimelineListScroll.Target(rowID: "turn-turn\(turn)", gap: rowTop))
            waitUntil("placed") { scroll.target == nil && list.cellForItem(at: failed) != nil }
        }
        flushMainQueue(in: window)
        let watched = [IndexPath(item: turn, section: 0), failed]
        func tops() -> [Int] {
            watched.map { path in list.cellForItem(at: path).map { drawnTop(of: $0, in: window) } ?? -9999 }
        }
        let before = tops()
        let cell = try XCTUnwrap(list.cellForItem(at: failed))
        let height = cell.frame.height
        let name = String(localized: "Details", bundle: .main)
        let details = try XCTUnwrap(accessibilityElement(named: name, in: cell), "no Details button")
        XCTAssertTrue(details.accessibilityActivate())

        var moved: [String] = []
        sampleFrames(Self.toggleFrames) { frame in
            let now = tops()
            if zip(before, now).contains(where: { abs($0 - $1) > 1 }) { moved.append("frame \(frame): \(now)") }
        }
        XCTAssertGreaterThan(list.cellForItem(at: failed)?.frame.height ?? 0, height + 20, "the details are open")
        XCTAssertEqual(moved, [], "rows at and above the error moved from \(before)")
    }

    /// SwiftUI builds the tree its buttons are pressed through only while something reads it, as a UI test does.
    private func setAccessibilityAutomation(_ enabled: Bool) throws {
        let library = try XCTUnwrap(dlopen("/usr/lib/libAccessibility.dylib", RTLD_NOW))
        let symbol = try XCTUnwrap(dlsym(library, "_AXSSetAutomationEnabled"))
        unsafeBitCast(symbol, to: (@convention(c) (Int32) -> Void).self)(enabled ? 1 : 0)
    }

    private func accessibilityElement(named name: String, in root: NSObject) -> NSObject? {
        if root.accessibilityLabel?.hasPrefix(name) == true { return root }
        var children: [NSObject] = (root as? UIView)?.subviews ?? []
        children += (root.accessibilityElements ?? []).compactMap { $0 as? NSObject }
        let count = root.accessibilityElementCount()
        if children.isEmpty, count != NSNotFound {
            children = (0..<count).compactMap { root.accessibilityElement(at: $0) as? NSObject }
        }
        for child in children {
            if let found = accessibilityElement(named: name, in: child) { return found }
        }
        return nil
    }

    /// Frames to watch: a push and its settling, and a toggle's fade, with room to spare at 60 Hz.
    private static let pushFrames = 72
    private static let toggleFrames = 36

    /// Calls `sample` on each of the next `frames` frames the screen draws.
    private func sampleFrames(_ frames: Int, _ sample: @escaping @MainActor (Int) -> Void) {
        let done = expectation(description: "\(frames) frames")
        let sampler = FrameSampler(frames: frames, sample: sample) { done.fulfill() }
        sampler.start()
        wait(for: [done], timeout: 10)
    }

    /// The window y of the topmost thing drawn in `cell`, as shown on screen.
    private func drawnTop(of cell: UICollectionViewCell, in window: UIWindow) -> Int {
        guard let windowLayer = window.layer.presentation() else { return -9999 }
        var top = CGFloat.greatestFiniteMagnitude
        func visit(_ layer: CALayer) {
            let shown = layer.presentation() ?? layer
            if layer.contents != nil || (layer.backgroundColor != nil && layer.bounds.height > 2) {
                let rect = shown.convert(shown.bounds, to: windowLayer)
                if rect.height > 2 { top = min(top, rect.minY) }
            }
            layer.sublayers?.forEach(visit)
        }
        visit(cell.contentView.layer)
        return top == .greatestFiniteMagnitude ? -9999 : Int(top.rounded())
    }

    private func shownOpacity(of view: UIView) -> Float {
        var opacity: Float = 1
        var current: UIView? = view
        while let layer = current?.layer {
            opacity *= (layer.presentation() ?? layer).opacity
            current = current?.superview
        }
        return opacity
    }
}

@Observable private final class PushPath {
    var items: [Bool] = []
}

private struct PushHost<Content: View>: View {
    @Bindable var path: PushPath
    @ViewBuilder let content: () -> Content

    var body: some View {
        NavigationStack(path: $path.items) {
            Color.clear.navigationDestination(for: Bool.self) { _ in content() }
        }
        .dynamicTypeSize(.large)
    }
}

/// Counts the screen's frames with a display link, so the tests watch frames rather than a clock.
@MainActor private final class FrameSampler: NSObject {
    private var remaining: Int
    private var frame = 0
    private let sample: @MainActor (Int) -> Void
    private let done: () -> Void
    private var link: CADisplayLink?

    init(frames: Int, sample: @escaping @MainActor (Int) -> Void, done: @escaping () -> Void) {
        remaining = frames
        self.sample = sample
        self.done = done
    }

    func start() {
        let link = CADisplayLink(target: self, selector: #selector(tick))
        link.add(to: .main, forMode: .common)
        self.link = link
    }

    @objc private func tick() {
        frame += 1
        sample(frame)
        remaining -= 1
        guard remaining <= 0 else { return }
        link?.invalidate()
        link = nil
        done()
    }
}
