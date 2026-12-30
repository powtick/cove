import XCTest

/// The topics tab and the pages it leads to (design/topics.md §8), and what the session list says of topics.
@MainActor
final class TopicsUITests: XCTestCase {
    override func setUp() {
        super.setUp()
        continueAfterFailure = false
    }

    private func launch(_ extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments =
            [
                "-cove-ui-fixture", "-cove-ui-topics", "-ApplePersistenceIgnoreState", "YES", "-AppleLanguages", "(en)",
                "-AppleLocale", "en_US",
            ] + extra
        app.launch()
        return app
    }

    private func keep(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    private func button(_ start: String, in app: XCUIApplication) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", start)).firstMatch
    }

    private func sessionPage(_ app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any)["session-title"].firstMatch
    }

    /// Whether the page looks the same at the window's edge on the height of two of its rows.
    private func sameColor(beside one: XCUIElement, and other: XCUIElement) -> Bool {
        guard let image = XCUIScreen.main.screenshot().image.cgImage else { return false }
        let scale = CGFloat(image.width) / XCUIApplication().frame.width
        func color(_ element: XCUIElement) -> [UInt8] {
            var pixel = [UInt8](repeating: 0, count: 4)
            let at = CGPoint(x: 4 * scale, y: element.frame.midY * scale)
            pixel.withUnsafeMutableBytes { bytes in
                let context = CGContext(
                    data: bytes.baseAddress, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
                    space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
                let place = CGRect(
                    x: -at.x, y: at.y - CGFloat(image.height) + 1, width: CGFloat(image.width),
                    height: CGFloat(image.height))
                context?.draw(image, in: place)
            }
            return pixel
        }
        return color(one) == color(other)
    }

    /// The app opens on the topics: a card says how many of its sessions wait and which is the most urgent, the tabs
    /// how many in topics and in none. Those that ended are put away.
    func testCardsAndTabs() {
        let app = launch()
        let topics = app.tabBars.buttons["Topics"]
        XCTAssertTrue(topics.waitForExistence(timeout: 10))
        XCTAssertTrue(topics.isSelected)
        XCTAssertEqual(app.tabBars.buttons.count, 3)
        XCTAssertEqual(topics.value as? String, "3 items")
        let card = app.buttons["Billing export"].firstMatch
        XCTAssertTrue(card.waitForExistence(timeout: 5))
        XCTAssertEqual(card.value as? String, "3 needs action, Release getting started guide")
        XCTAssertFalse(app.buttons["Dark theme"].exists)
        keep(app, "1-topics")
        button("Ended", in: app).tap()
        XCTAssertTrue(app.buttons["Dark theme"].waitForExistence(timeout: 5))

        // Right to its main session, and back.
        card.tap()
        XCTAssertTrue(sessionPage(app).waitForExistence(timeout: 5))
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(card.waitForExistence(timeout: 5))
        XCTAssertTrue(topics.isSelected)
    }

    /// The tree is one tap from any session of the topic, and one step back from another one is the main session.
    func testTree() throws {
        try XCTSkipIf(UIDevice.current.userInterfaceIdiom == .pad, "A page of a narrow window")
        let app = launch()
        let card = app.buttons["Billing export"].firstMatch
        XCTAssertTrue(card.waitForExistence(timeout: 10))
        card.tap()
        let tree = app.buttons["topic-tree"].firstMatch
        XCTAssertTrue(tree.waitForExistence(timeout: 5))
        XCTAssertEqual(tree.value as? String, "needs action")
        XCTAssertFalse(app.buttons["Terminal"].exists)
        keep(app, "1-main")
        tree.tap()
        XCTAssertTrue(app.navigationBars["Billing export"].waitForExistence(timeout: 5))
        let rows = app.buttons.matching(identifier: "topic-session")
        XCTAssertTrue(rows.firstMatch.waitForExistence(timeout: 5))
        XCTAssertTrue(rows.firstMatch.isSelected, "The one it was opened from")
        keep(app, "2-tree")
        let closed = button("Closed", in: app)
        XCTAssertTrue(
            sameColor(beside: closed, and: rows.firstMatch), "One page behind the cards and what is between them")
        closed.tap()
        XCTAssertTrue(rows.matching(NSPredicate(format: "label CONTAINS %@", "Closed")).firstMatch.exists)
        keep(app, "2-tree-closed")
        closed.tap()
        let draft = button("Draft plugin interface", in: app)
        XCTAssertTrue(draft.label.contains("lantern"), draft.label)
        draft.tap()
        XCTAssertTrue(app.navigationBars["Billing export"].waitForNonExistence(timeout: 5))
        keep(app, "3-other")
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertFalse(app.tabBars.buttons["Topics"].waitForExistence(timeout: 2), "The main session is under it")
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(card.waitForExistence(timeout: 5))
    }

    /// A wide window: the topics are one side of the sidebar, the session is beside them, and the tree comes down from
    /// its button.
    func testWideWindow() throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad, "Only a wide window")
        XCUIDevice.shared.orientation = .landscapeLeft
        let app = launch()
        let sides = app.segmentedControls["home-sides"].firstMatch
        XCTAssertTrue(sides.waitForExistence(timeout: 10))
        XCTAssertTrue(sides.buttons["Topics"].isSelected)
        let card = app.buttons["Billing export"].firstMatch
        XCTAssertTrue(card.waitForExistence(timeout: 5))
        keep(app, "1-topics")
        card.tap()
        let tree = app.buttons["topic-tree"].firstMatch
        XCTAssertTrue(tree.waitForExistence(timeout: 5))
        keep(app, "2-main")
        tree.tap()
        let draft = button("Draft plugin interface", in: app)
        XCTAssertTrue(draft.waitForExistence(timeout: 5))
        keep(app, "3-tree")
        draft.tap()
        XCTAssertTrue(draft.waitForNonExistence(timeout: 5), "The tree goes")
        XCTAssertTrue(card.isHittable)
        keep(app, "4-other")
        sides.buttons["Sessions"].tap()
        XCTAssertTrue(app.buttons["repo-filter"].firstMatch.waitForExistence(timeout: 5))
        keep(app, "5-sessions")
        sides.buttons["Topics"].tap()
        newTopicPage(app)
        XCTAssertTrue(card.isHittable)
        keep(app, "6-new")
    }

    private func openTopics() -> XCUIApplication {
        if UIDevice.current.userInterfaceIdiom == .pad { XCUIDevice.shared.orientation = .landscapeLeft }
        let app = launch()
        XCTAssertTrue(app.buttons["Billing export"].firstMatch.waitForExistence(timeout: 10))
        return app
    }

    func testTopicRepositories() {
        let app = openTopics()
        app.buttons["Billing export"].firstMatch.press(forDuration: 1)
        let item = app.buttons["Repositories"].firstMatch
        XCTAssertTrue(item.waitForExistence(timeout: 5))
        keep(app, "menu")
        item.tap()
        let home = app.buttons["topic-home"].firstMatch
        XCTAssertTrue(home.waitForExistence(timeout: 5))
        XCTAssertTrue(home.isEnabled)
        keep(app, "repositories")
        let harbor = app.buttons["topic-repository-harbor"].firstMatch
        XCTAssertTrue(harbor.waitForExistence(timeout: 5))
        harbor.tap()
        let note = app.descendants(matching: .any)["What it is for"].firstMatch
        XCTAssertTrue(note.waitForExistence(timeout: 5))
        keep(app, "note")
        app.navigationBars["harbor"].buttons.firstMatch.tap()
        XCTAssertTrue(home.waitForExistence(timeout: 5))
        home.tap()
        XCTAssertTrue(app.navigationBars["Billing export"].waitForExistence(timeout: 5))
        keep(app, "files")
    }

    func testTopicTreeRepositories() {
        let app = openTopics()
        app.buttons["Billing export"].firstMatch.tap()
        let tree = app.buttons["topic-tree"].firstMatch
        XCTAssertTrue(tree.waitForExistence(timeout: 5))
        keep(app, "main")
        tree.tap()
        let menu = app.buttons["topic-menu"].firstMatch
        XCTAssertTrue(menu.waitForExistence(timeout: 5))
        menu.tap()
        let item = app.buttons["Repositories"].firstMatch
        XCTAssertTrue(item.waitForExistence(timeout: 5))
        keep(app, "tree-menu")
        item.tap()
        XCTAssertTrue(app.buttons["topic-home"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertFalse(menu.exists)
        keep(app, "tree-repositories")
    }

    func testPickTopicRepositories() {
        let app = openTopics()
        app.buttons["new-topic"].firstMatch.tap()
        let add = app.buttons["topic-add-repository"].firstMatch
        XCTAssertTrue(add.waitForExistence(timeout: 5))
        if !add.isHittable { app.buttons["topic-new-session"].firstMatch.swipeUp() }
        add.tap()
        for name in ["harbor", "lantern"] {
            let row = app.buttons["topic-choice-\(name)"].firstMatch
            if name == "lantern", !row.exists || !row.isHittable {
                app.buttons["topic-choice-harbor"].firstMatch.swipeUp()
            }
            XCTAssertTrue(row.waitForExistence(timeout: 5))
            row.tap()
            XCTAssertTrue(waitFor { row.isSelected })
        }
        XCTAssertFalse(app.buttons["topic-choice-export"].exists)
        keep(app, "choose")
        app.navigationBars["Add Repository"].buttons.firstMatch.tap()
        XCTAssertTrue(app.navigationBars["New Topic"].waitForExistence(timeout: 5))
        if !add.exists || !add.isHittable { app.buttons["topic-new-session"].firstMatch.swipeUp() }
        XCTAssertTrue(add.waitForExistence(timeout: 5))
        keep(app, "form")
        app.buttons["create-topic"].firstMatch.tap()
        let target = app.buttons["new-target"].firstMatch
        XCTAssertTrue(target.waitForExistence(timeout: 5))
        XCTAssertFalse((target.value as? String ?? "").contains(" · "))
        keep(app, "start")
        target.tap()
        XCTAssertTrue(app.navigationBars["Choose Environment"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["Import Project…"].exists)
        keep(app, "devices")
    }

    /// A topic's menu asks before anything goes, and says what becomes of the open sessions.
    func testCardMenu() {
        let app = launch()
        let card = app.buttons["Billing export"].firstMatch
        XCTAssertTrue(card.waitForExistence(timeout: 10))
        card.press(forDuration: 1)
        for item in ["Rename", "Replace Main Session", "Dissolve Topic"] {
            XCTAssertTrue(app.buttons[item].waitForExistence(timeout: 5), item)
        }
        keep(app, "1-menu")
        app.buttons["Rename"].tap()
        let rename = app.alerts["Rename"]
        XCTAssertTrue(rename.waitForExistence(timeout: 5))
        XCTAssertEqual(rename.textFields.firstMatch.value as? String, "Billing export")
        rename.buttons["Cancel"].tap()
        card.press(forDuration: 1)
        app.buttons["Dissolve Topic"].tap()
        let ask = app.alerts["Dissolve topic “Billing export”?"]
        XCTAssertTrue(ask.waitForExistence(timeout: 5))
        XCTAssertTrue(
            ask.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "4 sessions are still open")).firstMatch
                .exists)
        XCTAssertTrue(ask.buttons["Dissolve Only"].exists && ask.buttons["Dissolve and Close Sessions"].exists)
        keep(app, "2-dissolve")
        ask.buttons["Cancel"].tap()
        XCTAssertTrue(card.exists)
    }

    /// The name under the agent on the page a topic is started on.
    private func topicName(_ app: XCUIApplication) -> XCUIElement { app.staticTexts["topic-name"].firstMatch }

    /// “+”, a name on the sheet or none, then “Next”: the page a topic is started on, ready to write on.
    private func newTopicPage(_ app: XCUIApplication, named typed: String = "", left: String = "") {
        XCTAssertTrue(app.buttons["new-topic"].firstMatch.waitForExistence(timeout: 10))
        app.buttons["new-topic"].firstMatch.tap()
        let next = app.buttons["create-topic"]
        XCTAssertTrue(next.waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["topic-new-session"].firstMatch.isSelected)
        let field = app.textFields["Topic name"].firstMatch
        XCTAssertEqual(field.value as? String ?? "", left)
        if typed.isEmpty {
            XCTAssertTrue(next.isEnabled && next.label == "Next", next.label)
            next.tap()
        } else {
            field.tap()
            field.typeText(typed + "\n")
        }
        XCTAssertTrue(next.waitForNonExistence(timeout: 5), "The sheet goes")
        XCTAssertTrue(topicName(app).waitForExistence(timeout: 5))
    }

    /// A new session leads the topic: the new-session page has the topic's name under the agent's, and with none given it
    /// takes the first words of the message. The topic can be in any domain that has topics, and the page left is as it was.
    func testNewTopic() {
        let wide = UIDevice.current.userInterfaceIdiom == .pad
        if wide { XCUIDevice.shared.orientation = .landscapeLeft }
        let app = launch()
        newTopicPage(app)
        let name = topicName(app)
        XCTAssertEqual(name.label, "New Topic")
        let prompt = app.descendants(matching: .any)["new-prompt"].firstMatch
        XCTAssertTrue(waitFor { prompt.value(forKey: "hasKeyboardFocus") as? Bool == true }, "Ready to write")
        XCTAssertFalse(app.buttons["new-send"].isEnabled)
        keep(app, "1-empty")
        prompt.typeText("Export the bills, tests first")
        XCTAssertTrue(waitFor { self.topicName(app).label == "Export the bills" }, name.label)
        XCTAssertTrue(app.buttons["new-send"].isEnabled)
        keep(app, "2-written")

        app.buttons["new-target"].tap()
        let domain = button("Domain, ", in: app)
        XCTAssertTrue(domain.waitForExistence(timeout: 5))
        keep(app, "3-environment")
        domain.tap()
        XCTAssertTrue(app.buttons["Lab"].firstMatch.waitForExistence(timeout: 5))
        app.buttons["Lab"].firstMatch.tap()
        XCTAssertTrue(app.buttons["Domain, Lab"].firstMatch.waitForExistence(timeout: 5))
        app.buttons["Mac mini"].firstMatch.tap()
        app.navigationBars["Choose Environment"].buttons["Close"].tap()
        XCTAssertTrue((app.buttons["new-target"].value as? String)?.hasPrefix("Mac mini") == true)
        XCTAssertEqual(prompt.value as? String, "Export the bills, tests first")

        func leave() {
            if wide { app.buttons["topic-card"].firstMatch.tap() } else { app.navigationBars.buttons["Back"].tap() }
        }
        leave()
        newTopicPage(app, named: "Webhooks")
        XCTAssertEqual(name.label, "Webhooks")
        XCTAssertEqual(prompt.value as? String, "Export the bills, tests first")
        keep(app, "4-named")
        leave()
        newTopicPage(app, left: "Webhooks")
        XCTAssertEqual(name.label, "Webhooks")
        XCTAssertEqual(prompt.value as? String, "Export the bills, tests first")
        // Nothing answers in the sample: what was written stays, with the reason.
        app.buttons["new-send"].tap()
        XCTAssertTrue(failure(in: app).waitForExistence(timeout: 5))
        XCTAssertEqual(name.label, "Webhooks")
        XCTAssertEqual(prompt.value as? String, "Export the bills, tests first")
    }

    /// A session that is there leads one; those in a topic are not offered. Picking one puts its title in as the name,
    /// in place of the one picked before, but not of a name that was written, which goes on to a new session's page.
    func testTopicOfAnExistingSession() {
        let app = launch()
        XCTAssertTrue(app.buttons["new-topic"].waitForExistence(timeout: 10))
        app.buttons["new-topic"].tap()
        let form = app.navigationBars["New Topic"]
        XCTAssertTrue(form.waitForExistence(timeout: 5))
        let name = app.textFields["Topic name"].firstMatch
        let create = app.buttons["create-topic"]
        let new = app.buttons["topic-new-session"].firstMatch
        let there = app.buttons["topic-existing"].firstMatch
        func pick(_ title: String) {
            there.tap()
            let row = button(title, in: app)
            XCTAssertTrue(row.waitForExistence(timeout: 5))
            keep(app, "menu-\(title.prefix(5))")
            row.tap()
            XCTAssertTrue(waitFor { there.value as? String == title }, "\(String(describing: there.value))")
        }
        XCTAssertTrue(there.waitForExistence(timeout: 5))
        XCTAssertLessThan(new.frame.maxY, there.frame.midY)
        XCTAssertTrue(new.isSelected && !there.isSelected && create.isEnabled && create.label == "Next", create.label)
        keep(app, "1-sheet")

        there.tap()
        let audit = button("Audit webhook signature check", in: app)
        XCTAssertTrue(audit.waitForExistence(timeout: 5))
        XCTAssertTrue(audit.label.contains("With 1 it sent out"), audit.label)
        XCTAssertFalse(button("Draft plugin interface", in: app).exists, "One in a topic is not offered")
        audit.tap()
        XCTAssertTrue(waitFor { create.label == "Create" && there.isSelected && !new.isSelected })
        XCTAssertEqual(name.value as? String, "Audit webhook signature check")
        keep(app, "2-picked")
        pick("Deploy preview environment")
        XCTAssertEqual(name.value as? String, "Deploy preview environment")
        name.tap()
        name.typeText(" twice")
        pick("Audit webhook signature check")
        XCTAssertEqual(name.value as? String, "Deploy preview environment twice")
        // Nothing answers in the sample: the form stays as it was, with the reason.
        create.tap()
        XCTAssertTrue(failure(in: app).waitForExistence(timeout: 5))
        XCTAssertTrue(form.exists && create.isEnabled)
        XCTAssertEqual(name.value as? String, "Deploy preview environment twice")
        keep(app, "3-refused")

        new.tap()
        XCTAssertTrue(waitFor { create.label == "Next" && new.isSelected && !there.isSelected })
        create.tap()
        XCTAssertTrue(form.waitForNonExistence(timeout: 5))
        XCTAssertTrue(topicName(app).waitForExistence(timeout: 5))
        XCTAssertEqual(topicName(app).label, "Deploy preview environment twice")
    }

    /// With every conversation in a topic there is only a new session to choose, and the name to write.
    func testNothingToChoose() {
        let app = launch(["-cove-ui-all-in-topics"])
        XCTAssertTrue(app.buttons["new-topic"].firstMatch.waitForExistence(timeout: 10))
        app.buttons["new-topic"].firstMatch.tap()
        let name = app.textFields["Topic name"].firstMatch
        XCTAssertTrue(name.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["topic-existing"].firstMatch.isEnabled)
        XCTAssertTrue(app.buttons["create-topic"].isEnabled)
        keep(app, "1-sheet")
        name.tap()
        name.typeText("Billing")
        keep(app, "2-named")
        app.buttons["create-topic"].tap()
        XCTAssertTrue(topicName(app).waitForExistence(timeout: 5))
        XCTAssertEqual(topicName(app).label, "Billing")
    }

    private func waitFor(_ condition: @escaping @MainActor () -> Bool) -> Bool {
        let met = XCTNSPredicateExpectation(
            predicate: NSPredicate { _, _ in MainActor.assumeIsolated { condition() } }, object: nil)
        return XCTWaiter.wait(for: [met], timeout: 5) == .completed
    }

    /// Why nothing came of it: “Couldn't …”, with either apostrophe.
    private func failure(in app: XCUIApplication) -> XCUIElement {
        app.staticTexts.matching(NSPredicate(format: "label MATCHES %@", "Couldn['’]t .*")).firstMatch
    }

    /// In the session list the sessions in topics are one row at the end; what another one sent out is under its number.
    func testSessionList() {
        let app = launch()
        XCTAssertTrue(app.tabBars.buttons["Sessions"].waitForExistence(timeout: 10))
        app.tabBars.buttons["Sessions"].tap()
        // Lab has sessions of the same names.
        app.buttons["domain-filter"].firstMatch.tap()
        XCTAssertTrue(app.buttons["Workshop"].firstMatch.waitForExistence(timeout: 5))
        app.buttons["Workshop"].firstMatch.tap()
        let audit = button("Audit webhook signature check", in: app)
        XCTAssertTrue(audit.waitForExistence(timeout: 5))
        XCTAssertFalse(button("Draft plugin interface", in: app).exists)
        let suite = button("Run integration suite locally", in: app)
        XCTAssertFalse(suite.exists)
        XCTAssertEqual(audit.value as? String, "Collapsed")
        keep(app, "1-list")
        // The number is a button of its own next to the title.
        let number = app.coordinate(withNormalizedOffset: .zero).withOffset(
            CGVector(dx: audit.frame.maxX - 60, dy: audit.frame.midY))
        number.tap()
        XCTAssertTrue(suite.waitForExistence(timeout: 5))
        XCTAssertEqual(audit.value as? String, "Expanded")
        XCTAssertTrue(app.tabBars.buttons["Topics"].exists, "Nothing opened")
        keep(app, "2-unfolded")

        let inTopics = button("Sessions in Topics 4", in: app)
        for _ in 0..<4 where !inTopics.isHittable { app.swipeUp(velocity: .slow) }
        XCTAssertEqual(inTopics.value as? String, "Collapsed")
        inTopics.tap()
        let draft = button("Draft plugin interface", in: app)
        XCTAssertTrue(draft.waitForExistence(timeout: 5))
        XCTAssertTrue(draft.label.hasSuffix("Billing export"), draft.label)
        keep(app, "3-in-topics")
    }

    /// Tapping a notification of a session that was sent out opens it; one step back is the topic's main session, then
    /// the topics.
    func testNotificationOpensOverTheMainSession() {
        let app = launch(["-cove-ui-notified-session"])
        XCTAssertTrue(sessionPage(app).waitForExistence(timeout: 10))
        let topics = app.tabBars.buttons["Topics"]
        XCTAssertFalse(topics.exists)
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertFalse(topics.waitForExistence(timeout: 2), "The main session is under it")
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(topics.waitForExistence(timeout: 5))
        XCTAssertTrue(topics.isSelected)
    }
}
