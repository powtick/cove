import XCTest

extension TopicsUITests {
    private func id(_ suffix: String) -> String { "0190a8f0-0000-7000-8000-000000000\(suffix)" }

    private func repository(_ app: XCUIApplication, _ device: String, _ workspace: String) -> XCUIElement {
        app.buttons["topic-repository-\(id(device))::\(id(workspace))"].firstMatch
    }

    private func choice(_ app: XCUIApplication, _ device: String, _ workspace: String) -> XCUIElement {
        app.buttons["topic-choice-\(id(device))::\(id(workspace))"].firstMatch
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
        let harbor = repository(app, "020", "100")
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
        for (device, workspace) in [("020", "100"), ("021", "110")] {
            let row = choice(app, device, workspace)
            if device == "021", !row.exists || !row.isHittable {
                choice(app, "020", "100").swipeUp()
            }
            XCTAssertTrue(row.waitForExistence(timeout: 5))
            row.tap()
            XCTAssertTrue(waitFor { row.isSelected })
        }
        XCTAssertFalse(choice(app, "020", "130").exists)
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
}
