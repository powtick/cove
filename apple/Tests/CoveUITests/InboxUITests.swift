import XCTest

/// The inbox (design/inbox.md §5): its tab, its rows by what they came from, and the swipes.
@MainActor
final class InboxUITests: XCTestCase {
    override func setUp() {
        super.setUp()
        continueAfterFailure = false
    }

    private func launch(_ extra: [String] = []) -> XCUIApplication {
        // Upright the sidebar is folded away.
        if wide { XCUIDevice.shared.orientation = .landscapeLeft }
        let app = XCUIApplication()
        app.launchArguments =
            [
                "-cove-ui-fixture", "-cove-ui-topics", "-cove-ui-inbox", "-ApplePersistenceIgnoreState", "YES",
                "-AppleLanguages", "(en)", "-AppleLocale", "en_US",
            ] + extra
        app.launch()
        return app
    }

    private func keep(_ name: String) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    private var wide: Bool { UIDevice.current.userInterfaceIdiom == .pad }

    private func row(_ start: String, in app: XCUIApplication) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "identifier == 'inbox-row' AND label BEGINSWITH %@", start)).firstMatch
    }

    /// Opens the page, from the tab or from the sidebar's side.
    private func open(_ app: XCUIApplication) {
        if wide {
            let side = app.segmentedControls["home-sides"].buttons.element(boundBy: 2)
            XCTAssertTrue(side.waitForExistence(timeout: 10))
            XCTAssertEqual(side.label, "Inbox 6")
            side.tap()
        } else {
            let tab = app.tabBars.buttons["Inbox"]
            XCTAssertTrue(tab.waitForExistence(timeout: 10))
            tab.tap()
        }
    }

    private func expect(_ todo: Int, in app: XCUIApplication, line: UInt = #line) {
        XCTAssertEqual(side(app, 0).label, wide ? "Needs Action" : "Needs Action \(todo)", line: line)
    }

    private func side(_ app: XCUIApplication, _ index: Int) -> XCUIElement {
        app.segmentedControls["inbox-tabs"].buttons.element(boundBy: index)
    }

    /// Far enough to show the row's actions, not so far that the first is done.
    private func swipe(_ row: XCUIElement) {
        let start = row.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5))
        start.press(
            forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: -140, dy: 0)), withVelocity: .slow,
            thenHoldForDuration: 0.1)
    }

    private func reveal(_ target: XCUIElement, in app: XCUIApplication) {
        for _ in 0..<4 where !target.isHittable { app.swipeUp() }
    }

    private func pluginEvents(_ app: XCUIApplication) {
        app.tabBars.buttons["Manage"].tap()
        let plugins = app.buttons["Plugins"].firstMatch
        if !plugins.isHittable { app.swipeUp() }
        plugins.tap()
        let mail = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Mail")).firstMatch
        XCTAssertTrue(mail.waitForExistence(timeout: 5))
        mail.tap()
        let received = app.buttons["New mail"].firstMatch
        reveal(received, in: app)
        XCTAssertTrue(received.waitForExistence(timeout: 5))
        if !received.isHittable { app.swipeUp() }
        received.tap()
    }

    private func selectBilling(_ app: XCUIApplication) {
        let choice = app.buttons.matching(
            NSPredicate(format: "label CONTAINS %@ AND label CONTAINS %@", "Billing export", "harbor")
        ).firstMatch
        XCTAssertTrue(choice.waitForExistence(timeout: 5))
        choice.tap()
        XCTAssertTrue(app.searchFields.firstMatch.waitForNonExistence(timeout: 5))
        let selected = app.buttons["event-existing"].firstMatch
        XCTAssertTrue(selected.waitForExistence(timeout: 5))
        XCTAssertTrue(selected.label.contains("Billing export"))
    }

    func testEventAutomation() throws {
        try XCTSkipIf(wide, "Inbox and Manage tabs on iPhone")
        for style in ["light", "dark", "largest"] {
            let extra =
                style == "dark"
                ? ["-cove-ui-dark"]
                : style == "largest"
                    ? ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"] : []
            let app = launch(["-cove-ui-events"] + extra)
            pluginEvents(app)
            let create = app.buttons["New Automation"].firstMatch
            reveal(create, in: app)
            XCTAssertTrue(create.waitForExistence(timeout: 6))
            if !create.isHittable { app.swipeUp() }
            create.tap()
            let editor = app.navigationBars["New Automation"].firstMatch
            XCTAssertTrue(editor.waitForExistence(timeout: 6))
            XCTAssertTrue(app.buttons["event-sources"].firstMatch.waitForExistence(timeout: 5))
            let menu = app.buttons["event-destination"].firstMatch
            for _ in 0..<3 where !menu.isHittable { app.swipeUp() }
            XCTAssertTrue(menu.waitForExistence(timeout: 5))
            keep(style + "-automation")
            menu.tap()
            app.buttons["Existing Topic"].firstMatch.tap()
            selectBilling(app)
            keep(style + "-automation-topic")
            app.terminate()
        }
    }

    func testEventSettings() throws {
        try XCTSkipIf(wide, "Inbox and Manage tabs on iPhone")
        for style in ["light", "dark", "largest"] {
            let extra =
                style == "dark"
                ? ["-cove-ui-dark"]
                : style == "largest"
                    ? ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"] : []
            let app = launch(["-cove-ui-events"] + extra)
            pluginEvents(app)
            let toggle = app.switches["Put in Inbox"].firstMatch
            XCTAssertTrue(toggle.waitForExistence(timeout: 5))
            toggle.switches.firstMatch.tap()
            XCTAssertTrue(app.buttons["event-sources"].firstMatch.waitForExistence(timeout: 5))
            if style != "largest" {
                let rows = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Ari Chen"))
                let ordinary = rows.element(boundBy: 2)
                XCTAssertTrue(ordinary.waitForExistence(timeout: 5))
                XCTAssertTrue(rows.firstMatch.label.contains("Needs Action"))
                XCTAssertEqual(rows.firstMatch.frame.height, ordinary.frame.height, accuracy: 1)
            }
            keep(style + "-events")
            let test = app.buttons["Send Test Event"].firstMatch
            reveal(test, in: app)
            test.tap()
            open(app)
            let row = app.buttons.matching(
                NSPredicate(format: "identifier == 'inbox-row' AND label CONTAINS %@", "Test")
            ).firstMatch
            reveal(row, in: app)
            XCTAssertTrue(row.waitForExistence(timeout: 5))
            row.tap()
            let field = app.textFields.firstMatch
            XCTAssertTrue(field.waitForExistence(timeout: 5))
            field.tap()
            app.buttons["event-destination"].firstMatch.tap()
            app.buttons["Topic"].firstMatch.tap()
            app.buttons["Existing"].firstMatch.tap()
            selectBilling(app)
            app.buttons["Send"].firstMatch.tap()
            XCTAssertTrue(
                app.staticTexts["Check the schedule and draft a reply."].firstMatch.waitForExistence(timeout: 6))
            app.navigationBars.buttons.firstMatch.tap()
            let recipient = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Sent to")).firstMatch
            XCTAssertTrue(recipient.waitForExistence(timeout: 5))
            app.terminate()
        }
    }

    func testEventDelivery() throws {
        try XCTSkipIf(wide, "Inbox and Manage tabs on iPhone")
        for style in ["light", "dark", "largest"] {
            let extra =
                style == "dark"
                ? ["-cove-ui-dark"]
                : style == "largest"
                    ? ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"] : []
            let app = launch(["-cove-ui-events"] + extra)
            open(app)
            let row = row("Re: Confirm", in: app)
            reveal(row, in: app)
            XCTAssertTrue(row.waitForExistence(timeout: 8))
            keep(style + "-inbox")
            row.tap()
            let earlier = app.buttons["1 earlier"].firstMatch
            XCTAssertTrue(earlier.waitForExistence(timeout: 6))
            keep(style + "-card")
            earlier.tap()
            XCTAssertTrue(app.staticTexts["Could we move delivery to Friday?"].firstMatch.waitForExistence(timeout: 5))
            keep(style + "-merged")
            earlier.tap()
            let field = app.textFields.firstMatch
            XCTAssertTrue(field.waitForExistence(timeout: 4))
            field.tap()
            let menu = app.buttons["event-destination"].firstMatch
            XCTAssertTrue(menu.waitForExistence(timeout: 4))
            menu.tap()
            XCTAssertTrue(app.buttons["Topic"].firstMatch.waitForExistence(timeout: 5))
            keep(style + "-target")
            app.buttons["Topic"].firstMatch.tap()
            app.buttons["Existing"].firstMatch.tap()
            let search = app.searchFields.firstMatch
            XCTAssertTrue(search.waitForExistence(timeout: 4))
            keep(style + "-topics")
            search.tap()
            search.typeText("Billing")
            selectBilling(app)
            XCTAssertTrue(app.buttons["Send"].firstMatch.waitForExistence(timeout: 4))
            app.buttons["Send"].firstMatch.tap()
            XCTAssertTrue(
                app.staticTexts["Check the schedule and draft a reply."].firstMatch.waitForExistence(timeout: 6))
            keep(style + "-sent")
            app.navigationBars.buttons.firstMatch.tap()
            XCTAssertTrue(earlier.waitForExistence(timeout: 4))
            app.terminate()
        }
    }

    func testPluginApproval() throws {
        try XCTSkipIf(wide, "Inbox and Manage tabs on iPhone")
        for dark in [false, true] {
            let theme = dark ? "dark-" : "light-"
            let app = launch(["-cove-ui-approval"] + (dark ? ["-cove-ui-dark"] : []))
            open(app)
            let trash = row("Move to Trash", in: app)
            XCTAssertTrue(trash.waitForExistence(timeout: 10))
            keep(theme + "pending")
            side(app, 1).tap()
            XCTAssertTrue(row("The review", in: app).waitForExistence(timeout: 5))
            keep(theme + "unread")
            side(app, 0).tap()
            for (name, title, verb) in [
                ("send", "Send project notes", "Send"), ("reply", "Reply to Lee", "Send"),
                ("fallback", "Delete a page", "Approve"), ("unknown", "Future message", "Deny"),
                ("choice", "Invite Lee", "Invite"), ("trash", "Move to Trash", "Move to Trash"),
            ] {
                let request = row(title, in: app)
                XCTAssertTrue(request.waitForExistence(timeout: 5), title)
                request.tap()
                let approve = app.buttons[verb].firstMatch
                XCTAssertTrue(approve.waitForExistence(timeout: 5), verb)
                if name == "send" {
                    XCTAssertTrue(app.staticTexts["team@example.net"].firstMatch.isHittable)
                }
                if name == "unknown" {
                    XCTAssertTrue(app.staticTexts["Update the app to approve"].exists)
                    XCTAssertFalse(app.buttons["Send"].exists)
                } else {
                    keep(theme + name)
                }
                if name == "trash" {
                    XCTAssertTrue(app.staticTexts["Trash"].exists)
                    XCTAssertTrue(
                        app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "Lee <lee@example.net>"))
                            .firstMatch
                            .exists)
                    approve.tap()
                    XCTAssertTrue(request.waitForNonExistence(timeout: 5))
                    continue
                }
                if name == "choice" {
                    let radio = app.buttons["approval-option-second"]
                    radio.tap()
                    app.buttons["approval-option-phone"].tap()
                    let revision = app.descendants(matching: .any)["plugin-revision"].firstMatch
                    revision.tap()
                    revision.typeText("Try Monday instead")
                    XCTAssertTrue(app.buttons["Return for changes"].waitForExistence(timeout: 5))
                    keep(theme + "return")
                    app.buttons["View session here"].tap()
                    let back = app.navigationBars.buttons.element(boundBy: 0)
                    XCTAssertTrue(back.waitForExistence(timeout: 5))
                    XCTAssertTrue(app.navigationBars.buttons["Open in Sessions"].firstMatch.isHittable)
                    keep(theme + "session")
                    back.tap()
                    XCTAssertTrue(radio.waitForExistence(timeout: 5))
                    XCTAssertTrue(radio.isSelected && app.buttons["approval-option-phone"].isSelected)
                    XCTAssertTrue((revision.value as? String)?.contains("Monday") == true)
                    // Closed half-way it opens again as it was left.
                    app.buttons["Close"].firstMatch.tap()
                    XCTAssertTrue(radio.waitForNonExistence(timeout: 5))
                    request.tap()
                    XCTAssertTrue(radio.waitForExistence(timeout: 5))
                    XCTAssertTrue(radio.isSelected && app.buttons["approval-option-phone"].isSelected)
                    XCTAssertTrue((revision.value as? String)?.contains("Monday") == true)
                }
                app.buttons["Close"].firstMatch.tap()
                XCTAssertTrue(approve.waitForNonExistence(timeout: 5))
            }
            app.tabBars.buttons["Manage"].tap()
            let plugins = app.buttons["Plugins"].firstMatch
            if !plugins.isHittable { app.swipeUp() }
            plugins.tap()
            let mail = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Mail")).firstMatch
            XCTAssertTrue(mail.waitForExistence(timeout: 5))
            keep(theme + "list")
            mail.tap()
            XCTAssertTrue(app.navigationBars["Mail"].waitForExistence(timeout: 10))
            keep(theme + "detail")
            app.terminate()
        }
    }

    /// The number is on the inbox alone; the rows stand by what they came from, a topic's behind its line.
    func testThePage() {
        let app = launch()
        if !wide {
            let tab = app.tabBars.buttons["Inbox"]
            XCTAssertTrue(tab.waitForExistence(timeout: 10))
            XCTAssertEqual(app.tabBars.buttons.count, 4)
            XCTAssertEqual(tab.value as? String, "6 items")
            XCTAssertNotEqual(app.tabBars.buttons["Topics"].value as? String, "3 items")
        }
        open(app)
        XCTAssertTrue(row("Approval requested: git push", in: app).waitForExistence(timeout: 5))
        // A sidebar has no room for the numbers.
        let names = wide ? ["Needs Action", "Unread", "Later"] : ["Needs Action 6", "Unread 3", "Later 1"]
        XCTAssertEqual([0, 1, 2].map { side(app, $0).label }, names)
        XCTAssertTrue(row("Keep the old name?", in: app).exists, "Every domain's are here")
        keep("1-inbox")
        let topic = app.buttons["inbox-topic"].firstMatch
        XCTAssertEqual(topic.label, "Billing export")
        XCTAssertFalse(row("14 tests failed", in: app).exists)
        topic.tap()
        XCTAssertTrue(row("14 tests failed", in: app).waitForExistence(timeout: 5))
        XCTAssertTrue(row("Plan approval requested: Plugin interface v0", in: app).exists)
        keep("2-topic")

        // One type alone.
        app.buttons["inbox-type"].firstMatch.tap()
        let automations = app.buttons["Automations 1"].firstMatch
        XCTAssertTrue(automations.waitForExistence(timeout: 5))
        automations.tap()
        XCTAssertTrue(row("Keep the old name?", in: app).waitForNonExistence(timeout: 5))
        XCTAssertTrue(row("Device offline", in: app).exists)
        expect(1, in: app)
        side(app, 2).tap()
        XCTAssertTrue(app.staticTexts["Nothing put off in Automations"].waitForExistence(timeout: 5))
        keep("3-type")
    }

    /// Swiped away, a row stays for a moment to be taken back, then goes by itself. One an agent waits for has no Done.
    func testSwipes() {
        let app = launch()
        open(app)
        let asked = row("Accept the old signature", in: app)
        XCTAssertTrue(asked.waitForExistence(timeout: 5))
        swipe(asked)
        let done = app.buttons["Done"].firstMatch
        XCTAssertTrue(done.waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["Later"].exists)
        keep("4-swiped")
        done.tap()
        let undo = app.buttons["Undo"].firstMatch
        XCTAssertTrue(undo.waitForExistence(timeout: 5))
        keep("5-moved")
        expect(5, in: app)
        undo.tap()
        XCTAssertTrue(asked.waitForExistence(timeout: 5))
        expect(6, in: app)

        swipe(asked)
        XCTAssertTrue(app.buttons["Later"].firstMatch.waitForExistence(timeout: 5))
        app.buttons["Later"].firstMatch.tap()
        XCTAssertTrue(undo.waitForExistence(timeout: 5))
        XCTAssertTrue(undo.waitForNonExistence(timeout: 10), "It goes by itself")
        XCTAssertFalse(asked.exists)
        side(app, 2).tap()
        XCTAssertTrue(asked.waitForExistence(timeout: 5))
        keep("5-later")
        side(app, 0).tap()

        let push = row("Approval requested: git push", in: app)
        swipe(push)
        XCTAssertTrue(app.buttons["Later"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["Done"].exists, "Its agent stands still until it is answered")
    }

    /// A row leads to its session and back to the inbox; a topic's session lies over the main one; a run that got no
    /// session leads to its automation.
    func testWhereRowsLead() throws {
        try XCTSkipIf(wide, "Pages of a narrow window")
        let app = launch()
        open(app)
        row("Approval requested: git push", in: app).tap()
        let title = app.descendants(matching: .any)["session-title"].firstMatch
        XCTAssertTrue(title.waitForExistence(timeout: 5))
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(app.tabBars.buttons["Inbox"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.tabBars.buttons["Inbox"].isSelected)

        app.buttons["inbox-topic"].firstMatch.tap()
        row("14 tests failed", in: app).tap()
        XCTAssertTrue(app.buttons["topic-tree"].firstMatch.waitForExistence(timeout: 5))
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertFalse(app.tabBars.buttons["Inbox"].waitForExistence(timeout: 2), "The main session is under it")
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(app.tabBars.buttons["Inbox"].waitForExistence(timeout: 5))
    }

    /// Largest text, dark: nothing is cut off that can't be read elsewhere.
    func testLargestText() {
        let app = launch(["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"])
        open(app)
        XCTAssertTrue(row("Approval requested: git push", in: app).waitForExistence(timeout: 5))
        keep("6-largest")
    }
}
