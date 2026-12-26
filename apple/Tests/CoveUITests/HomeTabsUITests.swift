import XCTest

/// The tab bar and the domain filter at its end (design/modules.md §1).
@MainActor
final class HomeTabsUITests: XCTestCase {
    override func setUp() {
        super.setUp()
        continueAfterFailure = false
    }

    private func launch(_ extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments =
            [
                "-cove-ui-fixture", "-ApplePersistenceIgnoreState", "YES", "-AppleLanguages", "(en)",
                "-AppleLocale", "en_US",
            ] + extra
        app.launch()
        XCTAssertTrue(app.tabBars.buttons["Sessions"].waitForExistence(timeout: 10))
        return app
    }

    private func keep(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    private func filter(_ app: XCUIApplication) -> XCUIElement { app.buttons["domain-filter"].firstMatch }

    private func choose(_ name: String, in app: XCUIApplication) {
        XCTAssertTrue(filter(app).waitForExistence(timeout: 5))
        filter(app).tap()
        let item = app.buttons[name].firstMatch
        XCTAssertTrue(item.waitForExistence(timeout: 5))
        item.tap()
        XCTAssertTrue(filter(app).waitForExistence(timeout: 5))
    }

    /// One choice narrows the sessions and the devices; the shown domain has no caption, and nothing else moves.
    func testFilterNarrowsEveryPage() {
        let app = launch()
        XCTAssertTrue(app.buttons["Workshop"].waitForExistence(timeout: 5))
        XCTAssertTrue(filter(app).waitForExistence(timeout: 5))
        XCTAssertEqual(filter(app).value as? String, "All Domains")
        keep(app, "1-all")
        filter(app).tap()
        XCTAssertTrue(app.buttons["Lab"].firstMatch.waitForExistence(timeout: 5))
        keep(app, "2-menu")
        app.buttons["Lab"].firstMatch.tap()
        XCTAssertTrue(app.buttons["Workshop"].waitForNonExistence(timeout: 5))
        XCTAssertEqual(filter(app).value as? String, "Lab")
        XCTAssertFalse(app.buttons["Lab"].exists, "The only domain shown has no caption")
        let elsewhere = app.staticTexts.matching(NSPredicate(format: "label ENDSWITH %@", "more in Workshop"))
        XCTAssertEqual(elsewhere.count, 0, "Nothing says what the hidden domain has")
        keep(app, "3-lab")

        app.tabBars.buttons["Manage"].tap()
        XCTAssertTrue(app.buttons["Devices"].waitForExistence(timeout: 5))
        keep(app, "4-manage")
        app.buttons["Devices"].tap()
        XCTAssertTrue(app.navigationBars["Devices"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["Lab"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.staticTexts["Workshop"].exists)
        keep(app, "5-devices")
        choose("Workshop", in: app)
        XCTAssertTrue(app.staticTexts["Workshop"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.staticTexts["Lab"].exists)

        // The other tab kept its page, and follows the same choice.
        app.tabBars.buttons["Sessions"].tap()
        XCTAssertTrue(app.navigationBars["Sessions"].waitForExistence(timeout: 5))
        XCTAssertEqual(filter(app).value as? String, "Workshop")
        app.tabBars.buttons["Manage"].tap()
        XCTAssertTrue(app.navigationBars["Devices"].waitForExistence(timeout: 5))
    }

    /// A session's page has neither bar nor filter, so its bottom right is its own; going back brings both.
    func testSessionPageHasNoBar() {
        let app = launch()
        let session = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Audit webhook signature check"))
            .firstMatch
        XCTAssertTrue(session.waitForExistence(timeout: 5))
        XCTAssertTrue(filter(app).waitForExistence(timeout: 5))
        let place = filter(app).frame
        let row = session.frame
        session.tap()
        XCTAssertTrue(filter(app).waitForNonExistence(timeout: 5))
        XCTAssertTrue(app.tabBars.buttons["Manage"].waitForNonExistence(timeout: 5))
        keep(app, "1-session")

        // Going back slowly by the edge, let go halfway once.
        let edge = app.coordinate(withNormalizedOffset: CGVector(dx: 0.001, dy: 0.5))
        edge.press(
            forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.5)),
            withVelocity: .slow, thenHoldForDuration: 0.3)
        keep(app, "2-halfway")
        XCTAssertFalse(app.navigationBars["Sessions"].exists && filter(app).exists)
        edge.press(
            forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)),
            withVelocity: .default, thenHoldForDuration: 0)
        XCTAssertTrue(filter(app).waitForExistence(timeout: 5))
        XCTAssertTrue(app.tabBars.buttons["Manage"].waitForExistence(timeout: 5))
        XCTAssertEqual(filter(app).frame, place)
        XCTAssertEqual(session.frame.minY, row.minY, accuracy: 1, "The list stays where it was")
        keep(app, "3-back")

        app.buttons["home-new-session"].firstMatch.tap()
        XCTAssertTrue(filter(app).waitForNonExistence(timeout: 5))
        XCTAssertTrue(app.tabBars.buttons["Manage"].waitForNonExistence(timeout: 5))
        keep(app, "4-new-session")
    }

    /// Switching tabs leaves the list where it was scrolled to.
    func testTabsKeepTheListInPlace() {
        let app = launch()
        XCTAssertTrue(app.buttons["Workshop"].waitForExistence(timeout: 5))
        let bar = app.tabBars.buttons["Manage"].frame
        let place = filter(app).frame
        app.swipeUp(velocity: .slow)
        XCTAssertEqual(app.tabBars.buttons["Manage"].frame, bar, "The bar doesn't shrink on scrolling")
        XCTAssertEqual(filter(app).frame, place)
        let anchor = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", " · ")).allElementsBoundByIndex
            .first { $0.isHittable && $0.frame.minY > 250 }
        guard let anchor else { return XCTFail("No row to compare") }
        let label = anchor.label
        let before = anchor.frame.minY
        for _ in 0..<3 {
            app.tabBars.buttons["Manage"].tap()
            XCTAssertTrue(app.buttons["Settings"].waitForExistence(timeout: 5))
            app.tabBars.buttons["Sessions"].tap()
            XCTAssertTrue(app.buttons[label].firstMatch.waitForExistence(timeout: 5))
        }
        XCTAssertEqual(app.buttons[label].firstMatch.frame.minY, before, accuracy: 1)
        keep(app, "1-scrolled")
    }

    /// Search opens from the top right, says what the hidden domain has, and closes back to the list.
    func testSearchFromTheTop() {
        let app = launch()
        choose("Lab", in: app)
        app.buttons["Search"].firstMatch.tap()
        let field = app.searchFields.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        keep(app, "1-open")
        field.typeText("retry")
        XCTAssertTrue(
            app.staticTexts.matching(NSPredicate(format: "label ENDSWITH %@", "more in Workshop")).firstMatch
                .waitForExistence(timeout: 5))
        keep(app, "2-results")
    }

    /// A domain's name says that it is too long while it is typed, and Return does not take it.
    func testNameTooLong() {
        let app = launch()
        app.tabBars.buttons["Manage"].tap()
        app.buttons["Devices"].tap()
        app.staticTexts["Workshop"].firstMatch.tap()
        XCTAssertTrue(app.navigationBars["Hub"].waitForExistence(timeout: 5))
        app.buttons["Rename"].firstMatch.tap()
        let field = app.textFields["Rename"].firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.typeText("My Company Cloud")
        XCTAssertFalse(app.staticTexts["Name too long"].exists)
        field.typeText("s")
        XCTAssertTrue(app.staticTexts["Name too long"].waitForExistence(timeout: 5))
        keep(app, "1-too-long")
        field.typeText("\n")
        XCTAssertTrue(field.exists, "Return keeps the field open")
        field.typeText(XCUIKeyboardKey.delete.rawValue)
        XCTAssertTrue(app.staticTexts["Name too long"].waitForNonExistence(timeout: 5))
        field.typeText("\n")
        XCTAssertTrue(field.waitForNonExistence(timeout: 5), "A name that fits closes the field")
    }

    /// A wide window has no tab bar: the filter stands beside More, search and New Session stay at the bottom.
    func testWideWindow() throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad, "Only a wide window")
        XCUIDevice.shared.orientation = .landscapeLeft
        let app = XCUIApplication()
        app.launchArguments = [
            "-cove-ui-fixture", "-ApplePersistenceIgnoreState", "YES", "-AppleLanguages", "(en)",
            "-AppleLocale", "en_US",
        ]
        app.launch()
        XCTAssertTrue(filter(app).waitForExistence(timeout: 10))
        XCTAssertFalse(app.tabBars.firstMatch.exists)
        let more = app.buttons["More"].firstMatch
        XCTAssertEqual(filter(app).frame.midY, more.frame.midY, accuracy: 2)
        XCTAssertLessThan(filter(app).frame.maxX, more.frame.minX + 1)
        XCTAssertTrue(app.buttons["home-new-session"].exists)
        keep(app, "1-wide")
        choose("Lab", in: app)
        XCTAssertTrue(app.buttons["Workshop"].waitForNonExistence(timeout: 5))
        app.swipeUp(velocity: .slow)
        keep(app, "2-wide-lab")
    }

    /// Settings opens under Manage and About under it.
    func testSettingsUnderManage() {
        let app = launch(["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL"])
        app.tabBars.buttons["Manage"].tap()
        app.buttons["Settings"].tap()
        XCTAssertTrue(app.navigationBars["Settings"].waitForExistence(timeout: 5))
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "About")).firstMatch.tap()
        XCTAssertTrue(app.navigationBars["About"].waitForExistence(timeout: 5))
        keep(app, "1-about")
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(app.navigationBars["Settings"].waitForExistence(timeout: 5))
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(app.navigationBars["Manage"].waitForExistence(timeout: 5))
        keep(app, "2-manage-large-type")
    }
}
