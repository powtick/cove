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
    private func open(_ app: XCUIApplication, expectedInbox: String = "Inbox 6") {
        if wide {
            let side = app.segmentedControls["home-sides"].buttons.element(boundBy: 2)
            XCTAssertTrue(side.waitForExistence(timeout: 10))
            XCTAssertEqual(side.label, expectedInbox)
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

    /// A tap lasts 66 ms. Just after the simulator starts, the app can hear of it only once it is over, and no switch takes
    /// it then. A short hold gives it time.
    private func turn(_ toggle: XCUIElement) { toggle.switches.firstMatch.press(forDuration: 0.2) }

    /// XCTest can report a row of a plugin's card underneath the pinned footer as hittable.
    private func revealAboveFooter(_ target: XCUIElement, in app: XCUIApplication) {
        let session = app.buttons["View session here"].firstMatch
        for _ in 0..<6 {
            if target.isHittable && target.frame.maxY < session.frame.minY - 4 { break }
            let start = session.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 50, dy: -40))
            start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: -230)))
        }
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

    /// The keyboard is up and what is under the box stands on it.
    private func above(_ button: XCUIElement, in app: XCUIApplication) {
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        XCTAssertTrue(button.wait(for: \.isHittable, toEqual: true, timeout: 3), "the keyboard covers the card's box")
    }

    private func box(_ app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any)["plugin-revision"].firstMatch
    }

    /// The menu's “Existing”, or in an automation its “Topic”, leads to a page of what there is; back without a pick
    /// nothing has changed.
    private func openTopics(_ app: XCUIApplication, automation: Bool = false) {
        let menu = app.buttons["event-destination"].firstMatch
        XCTAssertTrue(menu.waitForExistence(timeout: 5))
        menu.tap()
        let topic = app.buttons["Topic"].firstMatch
        XCTAssertTrue(topic.waitForExistence(timeout: 5))
        topic.tap()
        if !automation { app.buttons["Existing"].firstMatch.tap() }
        XCTAssertTrue(app.navigationBars["Topic"].waitForExistence(timeout: 5))
    }

    /// Three points inside each of its edges a button opens what is its own, and neither the keyboard nor its neighbor.
    private func pressEdges(
        _ button: XCUIElement, in app: XCUIApplication, opens its: XCUIElement, back: () -> Void, ready: () -> Void = {}
    ) {
        let frame = button.frame
        XCTAssertTrue(frame.width >= 44 && frame.height >= 44, "\(button.label) is \(frame)")
        for (x, y) in [
            (frame.minX + 3, frame.midY), (frame.maxX - 3, frame.midY), (frame.midX, frame.minY + 3),
            (frame.midX, frame.maxY - 3),
        ] {
            ready()
            app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: x, dy: y)).tap()
            XCTAssertTrue(its.waitForExistence(timeout: 3), "\(button.label) \(frame) is not pressed at \(x), \(y)")
            XCTAssertFalse(app.keyboards.firstMatch.exists)
            back()
            XCTAssertTrue(its.waitForNonExistence(timeout: 5))
        }
    }

    /// A press beside the menu, which is at the other side; one on the status bar leaves it open.
    private func leaveMenu(_ app: XCUIApplication) {
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.3)).tap()
    }

    /// The next button starts where this one ends, beside it or under it. A system button takes presses some way outside
    /// its edges, a menu takes none, so in a gap between them the wrong one opened.
    private func touching(_ one: XCUIElement, _ next: XCUIElement) {
        let (a, b) = (one.frame, next.frame)
        XCTAssertFalse(a.insetBy(dx: 0.5, dy: 0.5).intersects(b), "\(a) is over \(b)")
        XCTAssertTrue(abs(a.maxX - b.minX) < 1 || abs(a.maxY - b.minY) < 1, "a gap between \(a) and \(b)")
    }

    /// The two buttons over a box: as large as a finger, side by side or one under the other, and none over the next.
    func testDestinationEdges() throws {
        try XCTSkipIf(wide, "Inbox and Manage tabs on iPhone")
        for style in ["light", "largest"] {
            let extra =
                style == "largest"
                ? ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"] : []
            let app = launch(["-cove-ui-events"] + extra)
            pluginEvents(app)
            let mail = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Ari Chen")).firstMatch
            reveal(mail, in: app)
            mail.tap()
            let field = box(app)
            XCTAssertTrue(field.waitForExistence(timeout: 6))
            field.tap()
            field.typeText("Ask for Monday")
            // What is written stays when the card is closed: opened again it has the buttons, and no keyboard.
            let down = {
                guard app.keyboards.firstMatch.exists else { return }
                app.buttons["Close"].firstMatch.tap()
                XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 5))
                mail.tap()
                XCTAssertTrue(app.buttons["event-destination"].firstMatch.waitForExistence(timeout: 5))
            }
            down()
            let menu = app.buttons["event-destination"].firstMatch
            let place = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Claude Code · ")).firstMatch
            touching(menu, place)
            keep(style + "-edges")
            let topic = app.buttons["Topic"].firstMatch
            pressEdges(menu, in: app, opens: topic, back: { leaveMenu(app) })
            let environment = app.navigationBars["Choose Environment"]
            let write = { _ = app.keyboards.firstMatch.waitForExistence(timeout: 3) }
            let close = {
                environment.buttons["Close"].firstMatch.tap()
                write()
            }
            pressEdges(place, in: app, opens: environment, back: close, ready: down)
            down()
            // The box is the next below them: its upper edge writes.
            let top = min(field.frame.minY, field.frame.midY - 22) + 3
            app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: place.frame.midX, dy: top)).tap()
            XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
            XCTAssertFalse(environment.exists)
            down()
            openTopics(app)
            selectBilling(app)
            write()
            down()
            let existing = app.buttons["event-existing"].firstMatch
            touching(menu, existing)
            keep(style + "-edges-existing")
            let list = app.navigationBars["Topic"]
            let leave = {
                list.buttons.firstMatch.tap()
                write()
            }
            pressEdges(existing, in: app, opens: list, back: leave, ready: down)
            app.terminate()
        }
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
            keep(style + "-automation-trigger")
            // The event is one row; its page has a section for each plugin.
            XCTAssertFalse(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Plugin")).firstMatch.exists)
            app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Event, New mail")).firstMatch.tap()
            let kind = app.buttons["New mail"].firstMatch
            XCTAssertTrue(app.navigationBars["Event"].waitForExistence(timeout: 5) && kind.exists)
            kind.tap()
            XCTAssertTrue(kind.isSelected, "one always stays")
            keep(style + "-automation-events")
            app.navigationBars["Event"].buttons.firstMatch.tap()
            let menu = app.buttons["event-destination"].firstMatch
            for _ in 0..<3 where !menu.isHittable { app.swipeUp() }
            keep(style + "-automation")
            openTopics(app, automation: true)
            app.navigationBars["Topic"].buttons.firstMatch.tap()
            XCTAssertTrue(menu.waitForExistence(timeout: 5))
            XCTAssertTrue(menu.label.contains("A new session each time"))
            openTopics(app, automation: true)
            selectBilling(app)
            keep(style + "-automation-topic")
            // Alone in its row the button says it is as large as the row, so both are looked at together.
            let existing = app.buttons["event-existing"].firstMatch
            touching(menu, existing)
            pressEdges(menu, in: app, opens: app.buttons["Topic"].firstMatch, back: { leaveMenu(app) })
            let list = app.navigationBars["Topic"]
            pressEdges(existing, in: app, opens: list, back: { list.buttons.firstMatch.tap() })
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
            let sources = app.buttons["event-sources"].firstMatch
            XCTAssertTrue(sources.waitForExistence(timeout: 5))
            if style != "largest" {
                let waits = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Ari Chen")).firstMatch
                let given = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Lin Yue")).firstMatch
                XCTAssertTrue(waits.waitForExistence(timeout: 5) && given.exists)
                XCTAssertTrue(waits.label.contains("Needs Action · Ari Chen · Inbox"))
                XCTAssertEqual(waits.frame.height, given.frame.height, accuracy: 0.5)
            }
            keep(style + "-events")
            turn(toggle)
            XCTAssertTrue(sources.waitForNonExistence(timeout: 5))
            turn(toggle)
            XCTAssertTrue(sources.waitForExistence(timeout: 5))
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
            let field = box(app)
            XCTAssertTrue(field.waitForExistence(timeout: 5))
            field.tap()
            openTopics(app)
            selectBilling(app)
            app.buttons["Send"].firstMatch.tap()
            XCTAssertTrue(
                app.staticTexts["Check the schedule and draft a reply."].firstMatch.waitForExistence(timeout: 6))
            app.navigationBars.buttons.firstMatch.tap()
            XCTAssertTrue(app.buttons["View session here"].firstMatch.waitForExistence(timeout: 5))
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
            let before = app.staticTexts["Could we move delivery to Friday?"].firstMatch
            XCTAssertTrue(before.waitForExistence(timeout: 5))
            before.tap()
            keep(style + "-merged")
            earlier.tap()
            let field = box(app)
            let (send, done) = (app.buttons["Send"].firstMatch, app.buttons["Done"].firstMatch)
            XCTAssertTrue(done.waitForExistence(timeout: 4) && !send.exists)
            field.tap()
            XCTAssertTrue(send.waitForExistence(timeout: 4) && !done.exists)
            keep(style + "-asked")
            // The suggestion is selected: what is typed takes its place.
            field.typeText("Ask for Monday")
            XCTAssertEqual(field.value as? String, "Ask for Monday")
            let menu = app.buttons["event-destination"].firstMatch
            menu.tap()
            XCTAssertTrue(app.buttons["Topic"].firstMatch.waitForExistence(timeout: 5))
            keep(style + "-target")
            app.buttons["Topic"].firstMatch.tap()
            XCTAssertTrue(app.buttons["Existing"].firstMatch.waitForExistence(timeout: 5))
            keep(style + "-target-topic")
            app.buttons["Existing"].firstMatch.tap()
            XCTAssertTrue(app.navigationBars["Topic"].waitForExistence(timeout: 5))
            // Back without a pick nothing has changed, and the box has the keyboard again.
            app.navigationBars["Topic"].buttons.firstMatch.tap()
            XCTAssertTrue(send.waitForExistence(timeout: 5))
            XCTAssertTrue(menu.label.contains("New Session") && (field.value as? String) == "Ask for Monday")
            above(send, in: app)
            // So it is after the agent, device and folder.
            app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Claude Code · ")).firstMatch.tap()
            let environment = app.navigationBars["Choose Environment"]
            XCTAssertTrue(environment.waitForExistence(timeout: 5))
            environment.buttons["Close"].firstMatch.tap()
            XCTAssertTrue(environment.waitForNonExistence(timeout: 5))
            above(send, in: app)
            openTopics(app)
            keep(style + "-topics")
            let search = app.searchFields.firstMatch
            search.tap()
            search.typeText("Billing")
            selectBilling(app)
            XCTAssertEqual(field.value as? String, "Ask for Monday")
            above(send, in: app)
            keep(style + "-ready")
            send.tap()
            XCTAssertTrue(app.staticTexts["Ask for Monday"].firstMatch.waitForExistence(timeout: 6))
            keep(style + "-sent")
            app.navigationBars.buttons.firstMatch.tap()
            // Handed over the card stays, with its session and nothing left to do.
            XCTAssertTrue(app.buttons["View session here"].firstMatch.waitForExistence(timeout: 5))
            XCTAssertTrue(send.waitForNonExistence(timeout: 3), "the session's own is gone with it")
            XCTAssertTrue(earlier.exists && !done.exists)
            keep(style + "-back")
            app.buttons["Close"].firstMatch.tap()
            XCTAssertTrue(row.waitForNonExistence(timeout: 5))
            app.terminate()
        }
    }

    /// Twelve earlier events come ten at a time; the arrows stay where they were pressed on the shorter last page.
    func testEventEarlier() throws {
        try XCTSkipIf(wide, "Inbox and Manage tabs on iPhone")
        for style in ["light", "dark"] {
            let app = launch(["-cove-ui-events"] + (style == "dark" ? ["-cove-ui-dark"] : []))
            open(app)
            let row = row("Nightly build #412", in: app)
            reveal(row, in: app)
            row.tap()
            let earlier = app.buttons["12 earlier"].firstMatch
            XCTAssertTrue(earlier.waitForExistence(timeout: 6))
            earlier.tap()
            let next = app.buttons["Next Page"].firstMatch
            XCTAssertTrue(next.waitForExistence(timeout: 6))
            app.swipeUp()
            keep(style + "-earlier-first")
            let place = next.frame
            next.tap()
            XCTAssertTrue(app.staticTexts["11–12 / 12"].firstMatch.waitForExistence(timeout: 4))
            XCTAssertEqual(next.frame, place)
            keep(style + "-earlier-last")
            app.terminate()
        }
    }

    func testApprovalAttachment() throws {
        try XCTSkipIf(wide, "Inbox tab on iPhone")
        for style in ["light", "dark", "largest"] {
            let extra =
                style == "dark"
                ? ["-cove-ui-dark"]
                : style == "largest"
                    ? ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"] : []
            let app = launch(["-cove-ui-approval"] + extra)
            open(app)
            let request = row("Invite Lee", in: app)
            reveal(request, in: app)
            XCTAssertTrue(request.waitForExistence(timeout: 5))
            request.tap()
            let radio = app.buttons["approval-option-second"]
            XCTAssertTrue(radio.waitForExistence(timeout: 5))
            revealAboveFooter(radio, in: app)
            radio.tap()
            XCTAssertTrue(radio.isSelected)
            let revision = app.descendants(matching: .any)["plugin-revision"].firstMatch
            revision.tap()
            revision.typeText("Monday")
            XCTAssertTrue(app.buttons["Return for changes"].waitForExistence(timeout: 5))
            // Dismiss the software keyboard before comparing the sheet's scroll position.
            app.buttons["Close"].firstMatch.tap()
            XCTAssertTrue(radio.waitForNonExistence(timeout: 5))
            request.tap()
            XCTAssertTrue(radio.waitForExistence(timeout: 5))
            let file = app.buttons["approval-file-tool-demo"].firstMatch
            XCTAssertTrue(file.waitForExistence(timeout: 5))
            let session = app.buttons["View session here"].firstMatch
            revealAboveFooter(file, in: app)
            XCTAssertTrue(file.isHittable)
            XCTAssertLessThan(file.frame.maxY, session.frame.minY)
            let before = file.frame.minY
            keep("file-" + style)
            file.tap()
            let back = app.navigationBars.buttons["BackButton"].firstMatch
            XCTAssertTrue(back.waitForExistence(timeout: 5))
            XCTAssertTrue(back.isHittable)
            keep("preview-" + style)
            back.tap()
            XCTAssertTrue(file.waitForExistence(timeout: 5))
            XCTAssertTrue(radio.isSelected)
            XCTAssertTrue((revision.value as? String)?.contains("Monday") == true)
            XCTAssertTrue(file.isHittable)
            XCTAssertEqual(file.frame.minY, before, accuracy: 5)
            keep("returned-" + style)
            app.terminate()
        }
    }

    func testPluginAccountSubtitle() throws {
        for style in ["light", "dark"] {
            let app = launch(["-cove-ui-approval"] + (style == "dark" ? ["-cove-ui-dark"] : []))
            open(app, expectedInbox: "Inbox 8")
            let pending = row("Send project notes", in: app)
            XCTAssertTrue(pending.waitForExistence(timeout: 10))
            XCTAssertTrue(pending.label.contains("Mail · team@example.net"))
            keep((wide ? "ipad-" : "iphone-") + style + "-pending")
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

    /// No corner is cut off: both ends of the control, as drawn, look the same from the top down as from the bottom up.
    private func whole(_ control: XCUIElement, in app: XCUIApplication, line: UInt = #line) throws {
        // A sideways window's picture lies on its side.
        let screen = XCUIScreen.main.screenshot().image
        let format = UIGraphicsImageRendererFormat()
        format.scale = screen.scale
        let upright = UIGraphicsImageRenderer(size: screen.size, format: format).image { _ in screen.draw(at: .zero) }
        let image = try XCTUnwrap(upright.cgImage)
        let (width, height) = (image.width, image.height)
        let context = try XCTUnwrap(
            CGContext(
                data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width,
                space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue))
        context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
        let pixels = try XCTUnwrap(context.data).assumingMemoryBound(to: UInt8.self)
        func apart(_ one: (x: Int, y: Int), _ other: (x: Int, y: Int)) -> Bool {
            abs(Int(pixels[one.y * width + one.x]) - Int(pixels[other.y * width + other.x])) > 3
        }

        let (frame, scale) = (control.frame, CGFloat(width) / app.frame.width)
        let (from, to) = (Int((frame.minX - 4) * scale), Int((frame.maxX + 4) * scale))
        let (middle, inside) = (Int(frame.midY * scale), Int((frame.maxX - frame.height / 2) * scale))
        let page = (x: from, y: middle)
        let top = try XCTUnwrap((0..<middle).last { !apart((inside, $0), page) }) + 1
        let bottom = try XCTUnwrap((middle..<height).first { !apart((inside, $0), page) }) - 1
        let leading = try XCTUnwrap((from..<to).first { apart(($0, middle), page) })
        let trailing = try XCTUnwrap((from..<to).last { apart(($0, middle), page) })
        // No farther in than this, where the words begin.
        let depth = (bottom - top + 1) / 4
        let ends = [("leading", leading..<leading + depth), ("trailing", trailing + 1 - depth..<trailing + 1)]
        for (end, columns) in ends {
            let rows = 0..<(bottom - top + 1) / 2
            let uneven = rows.reduce(0) { sum, row in
                sum + columns.count { apart(($0, top + row), ($0, bottom - row)) }
            }
            let share = Double(uneven) / Double(rows.count * columns.count)
            XCTAssertLessThan(share, 0.01, "\(control.identifier) is cut off at its \(end) end", line: line)
        }
    }

    /// The number is on the inbox alone; the rows stand by what they came from, a topic's behind its line.
    func testThePage() throws {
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
        try whole(app.segmentedControls["inbox-tabs"], in: app)
        try whole(app.buttons["inbox-type"].firstMatch, in: app)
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
