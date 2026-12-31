import XCTest

/// Each opening becomes a conversation even before its first snapshot. A single back step returns to its list.
extension TopicsUITests {
    func testSendNewTopicInPlace() {
        let app = openTopics(["-cove-ui-topic-sample", "success"])
        newTopicPage(app, named: "Notifications")
        sendFirstMessage(app, list: "Topics")
        XCTAssertTrue(app.buttons["Notifications"].firstMatch.waitForExistence(timeout: 5))
    }

    func testSendNewSessionInPlace() {
        let app = openTopics(["-cove-ui-topic-sample", "success"])
        if UIDevice.current.userInterfaceIdiom == .pad {
            app.segmentedControls["home-sides"].buttons["Sessions"].tap()
        } else {
            app.tabBars.buttons["Sessions"].tap()
        }
        let start = app.buttons["home-new-session"].firstMatch
        XCTAssertTrue(start.waitForExistence(timeout: 5))
        start.tap()
        sendFirstMessage(app, list: "Sessions")
    }

    func testSendReplacementInPlace() {
        let app = openTopics(["-cove-ui-topic-sample", "success"])
        swipeCard(app)
        app.buttons["Replace Main Session"].firstMatch.tap()
        sendFirstMessage(app, list: "Topics", useDraft: true)
    }

    private func sendFirstMessage(_ app: XCUIApplication, list: String, useDraft: Bool = false) {
        let field = app.descendants(matching: .any)["new-prompt"].firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        if !useDraft {
            field.tap()
            field.typeText("Check how we handle offline devices")
        }
        let message = field.value as? String ?? ""
        XCTAssertFalse(message.isEmpty)
        keep(app, "before-send")
        app.buttons["new-send"].firstMatch.tap()
        XCTAssertTrue(sessionPage(app).waitForExistence(timeout: 5))
        XCTAssertTrue(app.descendants(matching: .any)["session-subtitle"].firstMatch.exists)
        let bubbles = app.staticTexts.matching(NSPredicate(format: "label == %@", message))
        XCTAssertTrue(bubbles.firstMatch.waitForExistence(timeout: 5))
        XCTAssertEqual(bubbles.count, 1)
        if list == "Topics" { XCTAssertTrue(app.buttons["topic-tree"].firstMatch.exists) }
        XCTAssertFalse(field.exists)
        XCTAssertFalse(app.keyboards.firstMatch.exists)
        keep(app, "after-send")
        if UIDevice.current.userInterfaceIdiom == .pad {
            XCTAssertTrue(app.segmentedControls["home-sides"].buttons[list].isSelected)
        } else {
            app.navigationBars.buttons["Back"].firstMatch.tap()
            let tab = app.tabBars.buttons[list]
            XCTAssertTrue(tab.waitForExistence(timeout: 5) && tab.isSelected)
        }
    }
}
