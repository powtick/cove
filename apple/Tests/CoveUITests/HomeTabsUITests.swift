import XCTest

/// The tab bar and the domain filter at the top left of its pages (design/modules.md §1).
@MainActor
final class HomeTabsUITests: XCTestCase {
    override func setUp() {
        super.setUp()
        continueAfterFailure = false
    }

    private func start(_ extra: [String]) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments =
            [
                "-cove-ui-fixture", "-ApplePersistenceIgnoreState", "YES", "-AppleLanguages", "(en)",
                "-AppleLocale", "en_US",
            ] + extra
        app.launch()
        return app
    }

    private func launch(_ extra: [String] = []) -> XCUIApplication {
        let app = start(extra)
        XCTAssertTrue(app.tabBars.buttons["Sessions"].waitForExistence(timeout: 10))
        return app
    }

    private func launchWide(_ extra: [String] = []) throws -> XCUIApplication {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad, "Only a wide window")
        XCUIDevice.shared.orientation = .landscapeLeft
        let app = start(extra)
        XCTAssertTrue(filter(app).waitForExistence(timeout: 10))
        return app
    }

    private func keep(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    /// The devices of a domain in the list: only while several domains are shown do they say whose they are.
    private func device(of domain: String, in app: XCUIApplication) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "\(domain) · ")).firstMatch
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

    /// Chooses in the Sessions tab while Manage has a page open, and comes back to it.
    private func chooseUnderSessions(_ name: String, in app: XCUIApplication) {
        XCTAssertFalse(filter(app).exists, "A pushed page has ‹ there")
        app.tabBars.buttons["Sessions"].tap()
        choose(name, in: app)
        app.tabBars.buttons["Manage"].tap()
    }

    /// The filter is at the top left, level with the page's own buttons, and the bar is in the middle of the window.
    func testPlaces() {
        let app = launch()
        let window = app.windows.firstMatch.frame
        XCTAssertTrue(filter(app).waitForExistence(timeout: 5))
        let place = filter(app).frame
        XCTAssertLessThan(place.maxX, window.midX / 2)
        XCTAssertEqual(place.midY, app.buttons["home-new-session"].firstMatch.frame.midY, accuracy: 2)
        let tabs = app.tabBars.buttons.allElementsBoundByIndex.map(\.frame).filter { !$0.isEmpty }
        XCTAssertEqual(app.tabBars.buttons.count, 2)
        let bar = tabs.reduce(CGRect.null) { $0.union($1) }
        XCTAssertEqual(bar.midX, window.midX, accuracy: 2)
        app.tabBars.buttons["Manage"].tap()
        XCTAssertTrue(app.buttons["Devices"].waitForExistence(timeout: 5))
        XCTAssertEqual(filter(app).frame, place, "The same place in both tabs")
    }

    /// One choice narrows the sessions and the devices; the shown domain is not named, and nothing else moves.
    func testFilterNarrowsEveryPage() {
        let app = launch()
        XCTAssertTrue(device(of: "Workshop", in: app).waitForExistence(timeout: 5))
        XCTAssertTrue(filter(app).waitForExistence(timeout: 5))
        XCTAssertEqual(filter(app).value as? String, "All Domains")
        keep(app, "1-all")
        filter(app).tap()
        XCTAssertTrue(app.buttons["Lab"].firstMatch.waitForExistence(timeout: 5))
        keep(app, "2-menu")
        app.buttons["Lab"].firstMatch.tap()
        XCTAssertTrue(device(of: "Workshop", in: app).waitForNonExistence(timeout: 5))
        XCTAssertEqual(filter(app).value as? String, "Lab")
        XCTAssertFalse(device(of: "Lab", in: app).exists, "The only domain shown is not named")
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

        // The other tab chooses for both, and this one kept its page.
        chooseUnderSessions("Workshop", in: app)
        XCTAssertTrue(app.navigationBars["Devices"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["Workshop"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.staticTexts["Lab"].exists)
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(filter(app).waitForExistence(timeout: 5))
        XCTAssertEqual(filter(app).value as? String, "Workshop")
        choose("All Domains", in: app)
        app.tabBars.buttons["Sessions"].tap()
        XCTAssertTrue(device(of: "Workshop", in: app).waitForExistence(timeout: 5), "Two domains shown are named again")
    }

    /// A session's page has neither bar nor filter, so its bars are its own; going back brings both.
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

    /// Swiping right anywhere on a session goes back; swiping left, up or down doesn't.
    func testSwipingBackFromASession() {
        let app = launch()
        let session = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Audit webhook signature check"))
            .firstMatch
        XCTAssertTrue(session.waitForExistence(timeout: 5))
        // The sample has no hub to read a conversation from.
        let page = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "Unable to reach the hub"))
            .firstMatch
        let swipe = { (from: CGVector, to: CGVector) in
            app.coordinate(withNormalizedOffset: from).press(
                forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: to), withVelocity: .fast,
                thenHoldForDuration: 0)
        }
        // From the edge and from well inside; both far enough for the system to go back however the finger lifts.
        for from in [0.001, 0.15] {
            session.tap()
            XCTAssertTrue(page.waitForExistence(timeout: 5))
            swipe(CGVector(dx: 0.5, dy: 0.3), CGVector(dx: 0.55, dy: 0.6))
            swipe(CGVector(dx: 0.8, dy: 0.4), CGVector(dx: 0.2, dy: 0.4))
            XCTAssertTrue(page.isHittable)
            swipe(CGVector(dx: from, dy: 0.4), CGVector(dx: 0.98, dy: 0.4))
            XCTAssertTrue(page.waitForNonExistence(timeout: 5), "Swiping from \(from)")
            XCTAssertTrue(app.tabBars.buttons["Manage"].waitForExistence(timeout: 5))
        }
    }

    /// Switching tabs leaves the list where it was scrolled to.
    func testTabsKeepTheListInPlace() {
        let app = launch()
        XCTAssertTrue(device(of: "Workshop", in: app).waitForExistence(timeout: 5))
        let bar = app.tabBars.buttons["Manage"].frame
        let place = filter(app).frame
        app.swipeUp(velocity: .slow)
        keep(app, "0-scrolled")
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

    /// Search opens from the top right and says what the hidden domain has.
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

    private func automation(_ app: XCUIApplication) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Nightly dependency check")).firstMatch
    }

    /// Automations follow the filter, their failure shows on Manage, and a run's session goes back to its automation.
    func testAutomationsUnderManage() {
        let app = launch()
        let manage = app.tabBars.buttons["Manage"]
        XCTAssertEqual(manage.value as? String, "!")
        manage.tap()
        let entry = app.buttons["Automations"].firstMatch
        XCTAssertTrue(entry.waitForExistence(timeout: 5))
        XCTAssertEqual(entry.value as? String, "An automation failed")
        entry.tap()
        XCTAssertTrue(app.navigationBars["Automations"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.buttons.matching(identifier: "New Automation").count, 2, "One for each domain")
        keep(app, "1-list")

        automation(app).tap()
        XCTAssertTrue(app.buttons["Run Now"].waitForExistence(timeout: 5))
        XCTAssertTrue(manage.isHittable)
        XCTAssertLessThan(app.buttons["Run Now"].frame.maxY, manage.frame.minY)
        keep(app, "2-page")
        let run = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Two dependencies are outdated"))
            .firstMatch
        XCTAssertTrue(run.waitForExistence(timeout: 5))
        run.tap()
        XCTAssertTrue(manage.waitForNonExistence(timeout: 5))
        keep(app, "3-session")
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(app.buttons["Run Now"].waitForExistence(timeout: 5), "Back to the automation")
        XCTAssertTrue(manage.waitForExistence(timeout: 5))

        // Filtering the page's domain away closes it; the list is the shown domain's, and a new one goes there.
        chooseUnderSessions("Lab", in: app)
        XCTAssertTrue(app.navigationBars["Automations"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.staticTexts["Workshop"].exists)
        XCTAssertFalse(app.staticTexts["Lab"].exists, "The only domain shown has no caption")
        XCTAssertEqual(app.buttons.matching(identifier: "New Automation").count, 1)
        keep(app, "4-lab")
        app.buttons["New Automation"].firstMatch.tap()
        XCTAssertTrue(app.navigationBars["New Automation"].waitForExistence(timeout: 5))
        keep(app, "5-new")
        app.navigationBars["New Automation"].buttons["Close"].tap()
        XCTAssertTrue(app.navigationBars["Automations"].waitForExistence(timeout: 5))
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(app.navigationBars["Manage"].waitForExistence(timeout: 5))
    }

    /// Plugins follow the filter, one that is signed out shows on Manage, and filtering a page's domain away closes it.
    func testPluginsUnderManage() {
        let app = launch()
        choose("Workshop", in: app)
        app.tabBars.buttons["Manage"].tap()
        let entry = app.buttons["Plugins"].firstMatch
        XCTAssertTrue(entry.waitForExistence(timeout: 5))
        XCTAssertEqual(entry.value as? String, "A plugin needs attention", "The mark counts the hidden domain too")
        entry.tap()
        XCTAssertTrue(app.navigationBars["Plugins"].waitForExistence(timeout: 5))
        let github = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "GitHub")).firstMatch
        let linear = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Linear, Sign-in expired"))
            .firstMatch
        XCTAssertTrue(github.waitForExistence(timeout: 5))
        XCTAssertFalse(linear.exists)
        XCTAssertFalse(app.staticTexts["Workshop"].exists, "The only domain shown has no caption")
        XCTAssertEqual(app.buttons.matching(identifier: "Add Plugin").count, 1)
        chooseUnderSessions("All Domains", in: app)
        XCTAssertEqual(app.buttons.matching(identifier: "Add Plugin").count, 2, "One for each domain")
        XCTAssertTrue(linear.waitForExistence(timeout: 5))
        XCTAssertTrue(linear.label.contains("Sign-in expired"))
        XCTAssertTrue(app.staticTexts["Workshop"].exists)
        keep(app, "1-list")

        linear.tap()
        XCTAssertTrue(app.navigationBars["Linear"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["Sign In Again"].exists)
        XCTAssertTrue(app.tabBars.buttons["Manage"].isHittable)
        keep(app, "2-page")
        chooseUnderSessions("Lab", in: app)
        XCTAssertTrue(app.navigationBars["Linear"].waitForExistence(timeout: 5), "A shown domain's page stays")
        chooseUnderSessions("Workshop", in: app)
        XCTAssertTrue(app.navigationBars["Plugins"].waitForExistence(timeout: 5))
        XCTAssertTrue(linear.waitForNonExistence(timeout: 5))
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(app.navigationBars["Manage"].waitForExistence(timeout: 5))
    }

    /// A plugin is added, installed, set and removed on the phone; a domain with nothing has a way to begin.
    func testManagingPlugins() {
        let app = launch()
        choose("Workshop", in: app)
        app.tabBars.buttons["Manage"].tap()
        app.buttons["Plugins"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["Harbor plugins"].waitForExistence(timeout: 5))
        let row = { (name: String) in
            app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", name)).firstMatch
        }

        app.navigationBars.buttons["Add Plugin"].tap()
        XCTAssertTrue(app.navigationBars["Remote Repository"].waitForExistence(timeout: 5))
        let add = app.navigationBars["Remote Repository"].buttons["Add"]
        XCTAssertFalse(add.isEnabled)
        app.textFields["Repository address"].typeText("https://github.com/harbor/plugins")
        XCTAssertTrue(add.isEnabled)
        keep(app, "1-add")
        app.navigationBars["Remote Repository"].buttons["Close"].tap()

        row("RSS").tap()
        XCTAssertTrue(app.navigationBars["RSS"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["Install"].isHittable)
        XCTAssertTrue(app.staticTexts["New article"].exists)
        keep(app, "2-offer")
        app.navigationBars.buttons.firstMatch.tap()

        XCTAssertTrue(row("Sentry").waitForExistence(timeout: 5))
        XCTAssertTrue(row("Sentry").label.contains("Update"))
        row("Sentry").tap()
        XCTAssertTrue(app.buttons["Update to 0.4.0"].waitForExistence(timeout: 5))
        app.navigationBars.buttons.firstMatch.tap()

        XCTAssertTrue(row("GitHub").waitForExistence(timeout: 5))
        row("GitHub").tap()
        XCTAssertTrue(app.buttons["Settings"].waitForExistence(timeout: 5))
        app.navigationBars["GitHub"].buttons["More"].tap()
        for item in ["Restart", "Add Account", "Turn Off", "Sign Out", "Remove"] {
            XCTAssertTrue(app.buttons[item].waitForExistence(timeout: 5), item)
        }
        // Removing asks the hub first what the plugin saved, and the sample data has no hub.
        keep(app, "3-menu")
        app.buttons["Add Account"].tap()
        XCTAssertTrue(app.navigationBars["Add a GitHub Account"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.textFields["Short name"].value as? String, "github-2")
    }

    /// A notification of an automation opens its page in Manage over the list, whatever was on screen.
    func testNotificationOpensItsAutomation() {
        let app = launch(["-cove-ui-notified"])
        for start in ["cold", "warm"] {
            XCTAssertTrue(app.buttons["Run Now"].waitForExistence(timeout: 10), start)
            XCTAssertTrue(app.tabBars.buttons["Manage"].isSelected)
            keep(app, "1-\(start)")
            app.navigationBars.buttons.firstMatch.tap()
            XCTAssertTrue(app.navigationBars["Automations"].waitForExistence(timeout: 5))
            app.navigationBars.buttons.firstMatch.tap()
            XCTAssertTrue(app.navigationBars["Manage"].waitForExistence(timeout: 5))
            guard start == "cold" else {
                XCTAssertEqual(filter(app).value as? String, "Workshop", "A notification leaves the filter alone")
                return
            }
            // The next one comes while a session is open and only the other domain shows.
            app.tabBars.buttons["Sessions"].tap()
            choose("Workshop", in: app)
            app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Audit webhook signature check"))
                .firstMatch.tap()
            XCTAssertTrue(filter(app).waitForNonExistence(timeout: 5))
            XCUIDevice.shared.press(.home)
            XCTAssertTrue(app.wait(for: .runningBackground, timeout: 5))
            app.activate()
        }
    }

    /// A wide window has no tab bar: the filter stands beside More, search and New Session stay at the bottom.
    func testWideWindow() throws {
        let app = try launchWide()
        XCTAssertFalse(app.tabBars.firstMatch.exists)
        let more = app.buttons["home-more"].firstMatch
        XCTAssertEqual(filter(app).frame.midY, more.frame.midY, accuracy: 2)
        XCTAssertLessThan(filter(app).frame.maxX, more.frame.minX + 1)
        XCTAssertTrue(app.buttons["home-new-session"].exists)
        keep(app, "1-wide")
        choose("Lab", in: app)
        XCTAssertTrue(device(of: "Workshop", in: app).waitForNonExistence(timeout: 5))
        app.swipeUp(velocity: .slow)
        keep(app, "2-wide-lab")
    }

    /// On a wide window a notified automation opens beside the sessions; filtering its domain away shows the list.
    func testWideAutomations() throws {
        let app = try launchWide(["-cove-ui-notified"])
        XCTAssertTrue(app.buttons["Run Now"].waitForExistence(timeout: 10))
        keep(app, "1-wide-page")
        choose("Workshop", in: app)
        XCTAssertTrue(app.navigationBars["Automations"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["Run Now"].waitForNonExistence(timeout: 5))
        XCTAssertEqual(app.buttons.matching(identifier: "New Automation").count, 1)
        automation(app).tap()
        XCTAssertTrue(app.buttons["Run Now"].waitForExistence(timeout: 5))
        choose("All Domains", in: app)
        XCTAssertTrue(app.buttons["Run Now"].exists, "A shown domain's page stays")
        app.buttons["home-more"].firstMatch.tap()
        // The page's own back button has the same name.
        let entry = app.buttons.matching(
            NSPredicate(format: "label BEGINSWITH %@ AND identifier != %@", "Automations", "BackButton")
        ).firstMatch
        XCTAssertTrue(entry.waitForExistence(timeout: 5))
        keep(app, "2-wide-more")
        entry.tap()
        XCTAssertTrue(app.navigationBars["Automations"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.buttons.matching(identifier: "New Automation").count, 2)
        keep(app, "3-wide-list")
    }

    /// On a wide window the plugins open from More, a plugin's page over their list.
    func testWidePlugins() throws {
        let app = try launchWide()
        app.buttons["home-more"].firstMatch.tap()
        let entry = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Plugins")).firstMatch
        XCTAssertTrue(entry.waitForExistence(timeout: 5))
        keep(app, "1-wide-more")
        entry.tap()
        XCTAssertTrue(app.navigationBars["Plugins"].waitForExistence(timeout: 5))
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Linear, Sign-in expired")).firstMatch.tap()
        XCTAssertTrue(app.navigationBars["Linear"].waitForExistence(timeout: 5))
        keep(app, "2-wide-page")
        choose("Workshop", in: app)
        XCTAssertTrue(app.navigationBars["Plugins"].waitForExistence(timeout: 5))
        keep(app, "3-wide-list")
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
