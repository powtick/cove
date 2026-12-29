import XCTest

@MainActor
final class HomeListUITests: XCTestCase {
    private let harborRepoLabel = "harbor · main, Workshop · Mac mini"
    private let retryWorktreeLabel = "harbor · fix/retry-backoff"
    private let exportWorktreeLabel = "harbor · feat/export-csv"

    override func setUp() {
        super.setUp()
        continueAfterFailure = false
    }

    private func launchHome() -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = [
            "-cove-ui-fixture", "-ApplePersistenceIgnoreState", "YES",
            "-AppleLanguages", "(en)", "-AppleLocale", "en_US",
        ]
        app.launch()
        XCTAssertTrue(app.buttons[harborRepoLabel].firstMatch.waitForExistence(timeout: 10))
        return app
    }

    private func waitFor(timeout: TimeInterval = 5, _ condition: @escaping @MainActor () -> Bool) -> Bool {
        let predicate = NSPredicate { _, _ in MainActor.assumeIsolated { condition() } }
        let expectation = XCTNSPredicateExpectation(predicate: predicate, object: nil)
        return XCTWaiter.wait(for: [expectation], timeout: timeout) == .completed
    }

    private func swipeActionButton(named title: String, near rowY: CGFloat, in app: XCUIApplication) -> XCUIElement? {
        app.buttons.matching(identifier: title).allElementsBoundByIndex.first {
            $0.exists && abs($0.frame.midY - rowY) < 30
        }
    }

    /// Regression for the iOS 26+ SwiftUI LongPressGesture bug: a swipe starting on a row must scroll the list.
    func testSwipeStartingOnRowScrollsList() {
        let app = launchHome()
        let anchor = app.buttons["Workshop · Mac mini"].firstMatch
        let startRow = app.buttons[exportWorktreeLabel].firstMatch
        XCTAssertTrue(anchor.waitForExistence(timeout: 5))
        XCTAssertTrue(startRow.waitForExistence(timeout: 5))

        let initialY = anchor.frame.minY
        let start = startRow.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        let end = start.withOffset(CGVector(dx: 0, dy: -320))
        start.press(forDuration: 0.05, thenDragTo: end, withVelocity: .fast, thenHoldForDuration: 0)

        let newSessionButton = app.buttons["home-new-session"].firstMatch
        let scrolled = waitFor(timeout: 5) {
            app.state == .runningForeground && newSessionButton.exists
                && (!anchor.exists || initialY - anchor.frame.minY > 80)
        }
        XCTAssertTrue(
            scrolled,
            "Swiping upward from a list row must scroll the list (initialY=\(initialY), currentY=\(anchor.frame.minY))"
        )
    }

    /// Hold-and-drag swaps two sibling worktrees while keeping the list itself from scrolling.
    func testHoldAndDragSwapsSiblingsWithoutScrolling() {
        let app = launchHome()
        let anchor = app.buttons["Workshop · Mac mini"].firstMatch
        let first = app.buttons[retryWorktreeLabel].firstMatch
        let second = app.buttons[exportWorktreeLabel].firstMatch
        XCTAssertTrue(first.waitForExistence(timeout: 5))
        XCTAssertTrue(second.waitForExistence(timeout: 5))

        let anchorY = anchor.frame.minY
        let firstY = first.frame.minY
        let secondY = second.frame.minY
        XCTAssertLessThan(firstY, secondY, "Expected fix/retry-backoff above feat/export-csv before drag")

        let dragStart = app.coordinate(
            withNormalizedOffset: CGVector(dx: 0.3, dy: second.frame.midY / app.frame.height))
        let dragEnd = app.coordinate(
            withNormalizedOffset: CGVector(dx: 0.3, dy: (firstY - 8) / app.frame.height))
        dragStart.press(forDuration: 0.9, thenDragTo: dragEnd, withVelocity: .slow, thenHoldForDuration: 0.15)

        let swapped = waitFor(timeout: 5) {
            second.exists && first.exists && second.frame.minY < first.frame.minY
        }
        XCTAssertTrue(
            swapped,
            "Hold-and-drag must swap sibling worktrees (secondY=\(second.frame.minY), firstY=\(first.frame.minY))"
        )
        XCTAssertEqual(
            anchor.frame.minY, anchorY, accuracy: 2,
            "The list must not scroll while holding and dragging a row"
        )
        XCTAssertEqual(second.value as? String, "Expanded", "Dragging a worktree must not fold it")
        XCTAssertEqual(first.value as? String, "Expanded", "Dropping near a sibling worktree must not fold it")
    }

    /// Holding a liftable row for 0.9s and releasing in place must neither fold it nor open a session.
    func testHoldAndReleaseInPlaceDoesNotFoldOrOpen() {
        let app = launchHome()
        let worktree = app.buttons[retryWorktreeLabel].firstMatch
        let worktreeSession = app.buttons.matching(
            NSPredicate(format: "label BEGINSWITH %@", "Add jitter to retry backoff")
        ).firstMatch
        let primarySession = app.buttons.matching(
            NSPredicate(format: "label BEGINSWITH %@", "Audit webhook signature check")
        ).firstMatch
        XCTAssertTrue(worktree.waitForExistence(timeout: 5))
        XCTAssertTrue(worktreeSession.waitForExistence(timeout: 5))
        XCTAssertTrue(primarySession.waitForExistence(timeout: 5))

        worktree.press(forDuration: 0.9)
        XCTAssertEqual(worktree.value as? String, "Expanded", "Holding and releasing in place must not fold a worktree")
        XCTAssertTrue(worktreeSession.exists)

        // A subsequent tap still folds normally, confirming `.disabled(reorder.lift != nil)` cleared.
        worktree.tap()
        XCTAssertTrue(waitFor(timeout: 5) { !worktreeSession.exists })
        worktree.tap()
        XCTAssertTrue(worktreeSession.waitForExistence(timeout: 5))

        // Holding a liftable session row (one with a sibling under main) and releasing in place must not open it.
        primarySession.press(forDuration: 0.9)
        XCTAssertTrue(app.buttons[harborRepoLabel].firstMatch.exists, "Holding a session row in place must not open it")
    }

    /// Dragging a lifted row within its own slot and releasing over it must return home without folding or opening.
    func testDragWithinOriginalSlotDoesNotFoldOrOpen() {
        let app = launchHome()
        let first = app.buttons[retryWorktreeLabel].firstMatch
        let second = app.buttons[exportWorktreeLabel].firstMatch
        let exportSession = app.buttons.matching(
            NSPredicate(format: "label BEGINSWITH %@", "Paginate CSV export")
        ).firstMatch
        XCTAssertTrue(first.waitForExistence(timeout: 5))
        XCTAssertTrue(second.waitForExistence(timeout: 5))
        XCTAssertTrue(exportSession.waitForExistence(timeout: 5))

        let start = second.coordinate(withNormalizedOffset: CGVector(dx: 0.4, dy: 0.5))
        let sameSlot = start.withOffset(CGVector(dx: 0, dy: -16))
        start.press(forDuration: 0.9, thenDragTo: sameSlot, withVelocity: .slow, thenHoldForDuration: 0.15)

        XCTAssertTrue(waitFor(timeout: 5) { first.exists && second.exists && first.frame.minY < second.frame.minY })
        XCTAssertEqual(second.value as? String, "Expanded", "Releasing in the original slot must not fold the row")
        XCTAssertEqual(first.value as? String, "Expanded")
        XCTAssertTrue(exportSession.exists)
    }

    /// Tapping anywhere on a repository row (not just the chevron) folds and unfolds it.
    func testTapRepositoryRowFoldsAndUnfolds() {
        let app = launchHome()
        let repo = app.buttons[harborRepoLabel].firstMatch
        let worktree = app.buttons[retryWorktreeLabel].firstMatch
        let nextDevice = app.buttons["Workshop · MacBook Pro"].firstMatch
        // The other domain has the same branch, and a tall screen shows it once this one is folded.
        let underRepo = {
            worktree.exists && (!nextDevice.exists || worktree.frame.minY < nextDevice.frame.minY)
        }
        XCTAssertTrue(waitFor { underRepo() })
        XCTAssertEqual(repo.value as? String, "Expanded")

        // Tap the right side of the row to verify the whole row is the fold target.
        repo.coordinate(withNormalizedOffset: CGVector(dx: 0.65, dy: 0.5)).tap()
        XCTAssertTrue(waitFor { !underRepo() })
        XCTAssertEqual(repo.value as? String, "Collapsed")

        repo.coordinate(withNormalizedOffset: CGVector(dx: 0.65, dy: 0.5)).tap()
        XCTAssertTrue(waitFor { underRepo() })
        XCTAssertEqual(repo.value as? String, "Expanded")
    }

    /// Tapping anywhere on a worktree row folds and unfolds its sessions.
    func testTapWorktreeRowFoldsAndUnfolds() {
        let app = launchHome()
        let worktree = app.buttons[retryWorktreeLabel].firstMatch
        let session = app.buttons.matching(
            NSPredicate(format: "label BEGINSWITH %@", "Add jitter to retry backoff")
        ).firstMatch
        XCTAssertTrue(worktree.waitForExistence(timeout: 5))
        XCTAssertTrue(session.waitForExistence(timeout: 5))
        XCTAssertEqual(worktree.value as? String, "Expanded")

        worktree.coordinate(withNormalizedOffset: CGVector(dx: 0.6, dy: 0.5)).tap()
        XCTAssertTrue(waitFor(timeout: 5) { !session.exists })
        XCTAssertEqual(worktree.value as? String, "Collapsed")

        worktree.coordinate(withNormalizedOffset: CGVector(dx: 0.6, dy: 0.5)).tap()
        XCTAssertTrue(session.waitForExistence(timeout: 5))
        XCTAssertEqual(worktree.value as? String, "Expanded")
    }

    /// Left-swiping a repository or worktree row reveals "More" and opens its sheet; tapping an empty repo does nothing.
    func testLeftSwipeShowsMoreAndOpensSheet() {
        let app = launchHome()
        let repo = app.buttons[harborRepoLabel].firstMatch
        XCTAssertTrue(repo.waitForExistence(timeout: 5))

        let terminal = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "zsh, Terminal,")).firstMatch
        XCTAssertTrue(terminal.waitForExistence(timeout: 5))
        let repoMidY = repo.frame.midY
        repo.swipeLeft()
        XCTAssertTrue(waitFor(timeout: 5) { self.swipeActionButton(named: "More", near: repoMidY, in: app) != nil })
        guard let repoMore = swipeActionButton(named: "More", near: repoMidY, in: app) else {
            XCTFail("Expected More swipe button on repository row")
            return
        }
        repoMore.tap()
        XCTAssertTrue(app.buttons["New Session Here"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["zsh"].exists)
        XCTAssertTrue(app.buttons["Pin Repository"].exists)
        XCTAssertTrue(app.buttons["Remove Project"].exists)
        app.buttons["Close"].firstMatch.tap()
        XCTAssertTrue(waitFor(timeout: 5) { !app.buttons["New Session Here"].exists })
        XCTAssertEqual(repo.value as? String, "Expanded")

        let worktree = app.buttons[retryWorktreeLabel].firstMatch
        XCTAssertTrue(worktree.waitForExistence(timeout: 5))
        let worktreeMidY = worktree.frame.midY
        worktree.swipeLeft()
        XCTAssertTrue(
            waitFor(timeout: 5) { self.swipeActionButton(named: "More", near: worktreeMidY, in: app) != nil })
        guard let worktreeMore = swipeActionButton(named: "More", near: worktreeMidY, in: app) else {
            XCTFail("Expected More swipe button on worktree row")
            return
        }
        worktreeMore.tap()
        XCTAssertTrue(app.buttons["New Session Here"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["Pin Repository"].exists)
        XCTAssertFalse(app.buttons["Remove Project"].exists)
        app.buttons["Close"].firstMatch.tap()
        XCTAssertTrue(waitFor(timeout: 5) { !app.buttons["New Session Here"].exists })

        // Session rows keep their trailing "Close Session" swipe action.
        let session = app.buttons.matching(
            NSPredicate(format: "label BEGINSWITH %@", "Audit webhook signature check")
        ).firstMatch
        XCTAssertTrue(session.waitForExistence(timeout: 5))
        let sessionMidY = session.frame.midY
        session.swipeLeft()
        XCTAssertTrue(
            waitFor(timeout: 5) { self.swipeActionButton(named: "Close Session", near: sessionMidY, in: app) != nil }
        )
    }

    /// A repository with no sessions has no fold action on tap, but still opens its sheet via left swipe "More".
    func testEmptyRepositoryIgnoresTapAndSwipesForMore() {
        let app = launchHome()
        // Fold Workshop's devices so Lab's empty repository rows sit right in view.
        for name in ["Mac mini", "MacBook Pro", "build-01"] {
            let device = app.buttons["Workshop · \(name)"].firstMatch
            XCTAssertTrue(device.waitForExistence(timeout: 5))
            device.tap()
        }
        let emptyRepoLabel = "lantern · main, Lab · MacBook Pro"
        let emptyRepo = app.descendants(matching: .any)[emptyRepoLabel].firstMatch
        XCTAssertTrue(emptyRepo.waitForExistence(timeout: 5))

        // Tapping an empty repository does nothing (no sheet opens, not folded).
        emptyRepo.tap()
        XCTAssertFalse(app.buttons["New Session Here"].exists)
        XCTAssertTrue(emptyRepo.exists)

        // Swiping left reveals "More" and opens its sheet.
        let midY = emptyRepo.frame.midY
        emptyRepo.swipeLeft()
        XCTAssertTrue(waitFor(timeout: 5) { self.swipeActionButton(named: "More", near: midY, in: app) != nil })
        guard let more = swipeActionButton(named: "More", near: midY, in: app) else {
            XCTFail("Expected More swipe button on empty repository row")
            return
        }
        more.tap()
        XCTAssertTrue(app.buttons["New Session Here"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["Pin Repository"].exists)
        XCTAssertTrue(app.buttons["Remove Project"].exists)
    }

    /// The list narrows to one repository from its first row, and goes back to all of them.
    func testRepositoryFilter() {
        let app = launchHome()
        let filter = app.buttons["repo-filter"].firstMatch
        XCTAssertTrue(filter.waitForExistence(timeout: 5))
        XCTAssertEqual(filter.value as? String, "All Repositories")
        filter.tap()
        let lantern = app.buttons["lantern"].firstMatch
        XCTAssertTrue(lantern.waitForExistence(timeout: 5))
        keep(app, "1-menu")
        lantern.tap()
        XCTAssertTrue(waitFor { !app.buttons[self.harborRepoLabel].firstMatch.exists })
        XCTAssertTrue((filter.value as? String)?.hasPrefix("lantern, ") == true, "Another repository needs the user")
        // One repository: its device, then every branch with a row of its own.
        XCTAssertTrue(app.buttons["lantern · main"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["lantern · feat/plugin-api"].firstMatch.exists)
        keep(app, "2-lantern")
        app.buttons["All Repositories"].firstMatch.tap()
        XCTAssertTrue(app.buttons[harborRepoLabel].firstMatch.waitForExistence(timeout: 5))
        XCTAssertEqual(filter.value as? String, "All Repositories")
    }

    private func keep(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
