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
        cardOptions(app)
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
        let note = app.descendants(matching: .any)["topic-repository-note"].firstMatch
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
        let done = app.navigationBars["Add Repository"].buttons["topic-repositories-done"]
        XCTAssertEqual(done.label, "Done")
        done.tap()
        XCTAssertTrue(app.navigationBars["New Topic"].waitForExistence(timeout: 5))
        let selected = app.descendants(matching: .any)["topic-selected-\(id("020"))::\(id("100"))"].firstMatch
        XCTAssertTrue(selected.waitForExistence(timeout: 5))
        XCTAssertTrue(selected.label.contains("harbor"))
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

    /// On a phone at the largest accessibility size, the last action is below the menu's fold.
    private func openLargeTopics() -> XCUIApplication {
        openTopics([
            "-UIPreferredContentSizeCategoryName", UIContentSizeCategory.accessibilityExtraExtraExtraLarge.rawValue,
        ])
    }

    private func checkDissolve(_ app: XCUIApplication, _ name: String) {
        let repositories = app.buttons["Repositories"].firstMatch
        XCTAssertTrue(repositories.waitForExistence(timeout: 5))
        let dissolve = app.buttons["Dissolve Topic"].firstMatch
        // A sliver of the last row can already be hittable while its label is still clipped.
        if UIDevice.current.userInterfaceIdiom == .phone || !dissolve.isHittable { repositories.swipeUp() }
        XCTAssertTrue(waitFor { dissolve.isHittable })
        keep(app, name)
        dissolve.tap()
        let alert = app.alerts["Dissolve topic “Billing export”?"]
        XCTAssertTrue(alert.waitForExistence(timeout: 5))
        keep(app, name + "-alert")
        let cancel = alert.buttons["Cancel"]
        if !cancel.isHittable { alert.buttons["Dissolve Only"].swipeUp() }
        XCTAssertTrue(waitFor { cancel.isHittable })
        cancel.tap()
    }

    func testTopicCardSwipeAtLargestSize() {
        let app = openLargeTopics()
        swipeCard(app)
        keep(app, "card-swipe")
        app.buttons["Dissolve Topic"].firstMatch.tap()
        XCTAssertTrue(app.alerts["Dissolve topic “Billing export”?"].waitForExistence(timeout: 5))
    }

    func testTopicTreeMenuScroll() {
        let app = openLargeTopics()
        app.buttons["Billing export"].firstMatch.tap()
        let tree = app.buttons["topic-tree"].firstMatch
        XCTAssertTrue(tree.waitForExistence(timeout: 5))
        tree.tap()
        let menu = app.buttons["topic-menu"].firstMatch
        XCTAssertTrue(menu.waitForExistence(timeout: 5))
        menu.tap()
        checkDissolve(app, "tree-scroll")
    }

    private func openRepositories(_ sample: String, ended: Bool = false) -> XCUIApplication {
        let app = openTopics(["-cove-ui-topic-sample", sample])
        if ended { button("Ended", in: app).tap() }
        cardOptions(app, ended ? "Dark theme" : "Billing export")
        let item = app.buttons["Repositories"].firstMatch
        XCTAssertTrue(item.waitForExistence(timeout: 5))
        item.tap()
        XCTAssertTrue(app.buttons["topic-home"].firstMatch.waitForExistence(timeout: 5))
        return app
    }

    func testTopicHomeNotCreated() {
        let app = openRepositories("edit", ended: true)
        let home = app.buttons["topic-home"].firstMatch
        XCTAssertFalse(home.isEnabled)
        XCTAssertTrue(home.label.contains("Not created yet"))
        keep(app, "not-created")
    }

    func testTopicDeviceOffline() {
        let app = openRepositories("offline")
        let home = app.buttons["topic-home"].firstMatch
        XCTAssertFalse(home.isEnabled)
        XCTAssertTrue(home.label.contains("Mac mini is offline"))
        XCTAssertTrue(repository(app, "020", "100").label.contains("Mac mini is offline"))
        keep(app, "offline")
        app.navigationBars["Repositories"].buttons["Add Repository"].tap()
        let add = app.buttons["topic-import-\(id("020"))"].firstMatch
        XCTAssertTrue(add.waitForExistence(timeout: 5))
        XCTAssertFalse(add.isEnabled)
        keep(app, "offline-picker")
        app.buttons["topic-repositories-done"].firstMatch.tap()
        XCTAssertTrue(app.navigationBars["Repositories"].waitForExistence(timeout: 5))
    }

    private func saveNote(in app: XCUIApplication) -> XCUIElement {
        repository(app, "021", "110").tap()
        let field = app.descendants(matching: .any)["topic-repository-note"].firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tap()
        field.typeText("Release notes")
        app.navigationBars["lantern"].buttons["Save"].tap()
        return field
    }

    func testTopicEditAndRemove() {
        let app = openRepositories("edit")
        let row = repository(app, "021", "110")
        _ = saveNote(in: app)
        XCTAssertTrue(row.waitForExistence(timeout: 5))
        XCTAssertTrue(row.label.contains("Release notes"))
        keep(app, "note-saved")
        row.swipeLeft()
        let remove = app.buttons["Remove"].firstMatch
        XCTAssertTrue(remove.waitForExistence(timeout: 5))
        remove.tap()
        XCTAssertTrue(row.waitForNonExistence(timeout: 5))
        XCTAssertTrue(repository(app, "020", "100").exists)
        keep(app, "removed")
    }

    func testTopicNoteFailure() {
        let app = openRepositories("noteFailure")
        let field = saveNote(in: app)
        let message = failure(in: app)
        XCTAssertTrue(message.waitForExistence(timeout: 5))
        XCTAssertTrue(message.label.contains("changed elsewhere"))
        XCTAssertEqual(field.value as? String, "Release notes")
        XCTAssertTrue(app.navigationBars["lantern"].buttons["Save"].isEnabled)
        keep(app, "note-failure")
    }

    func testTopicImport() {
        let app = openTopics(["-cove-ui-topic-sample", "edit"])
        app.buttons["new-topic"].firstMatch.tap()
        let add = app.buttons["topic-add-repository"].firstMatch
        XCTAssertTrue(add.waitForExistence(timeout: 5))
        add.tap()
        let start = app.buttons["topic-import-\(id("020"))"].firstMatch
        XCTAssertTrue(start.waitForExistence(timeout: 5))
        start.tap()
        let docs = button("docs", in: app)
        XCTAssertTrue(docs.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["topic-repositories-done"].firstMatch.exists)
        keep(app, "import")
        docs.tap()
        let use = app.buttons["Use this folder"].firstMatch
        XCTAssertTrue(app.navigationBars["docs"].waitForExistence(timeout: 5))
        use.tap()
        let choice = app.buttons["topic-choice-\(id("020"))::docs"].firstMatch
        XCTAssertTrue(choice.waitForExistence(timeout: 5))
        XCTAssertTrue(waitFor { choice.isSelected })
        keep(app, "imported")
    }

    private func replacement(_ sample: String) -> XCUIApplication {
        let app = openTopics(["-cove-ui-topic-sample", sample])
        replaceCardMain(app)
        let target = app.buttons["new-target"].firstMatch
        XCTAssertTrue(target.waitForExistence(timeout: 5))
        target.tap()
        let destination = app.buttons["MacBook Pro"].firstMatch
        XCTAssertTrue(destination.waitForExistence(timeout: 5))
        destination.tap()
        let close = app.navigationBars["Choose Environment"].buttons["Close"]
        close.tap()
        XCTAssertTrue(close.waitForNonExistence(timeout: 5))
        XCTAssertTrue((target.value as? String ?? "").contains("MacBook Pro"))
        if sample == "success" { keep(app, "replace") }
        return app
    }

    func testTopicMoveOffline() {
        let app = replacement("offline")
        let reason = app.staticTexts["The device with the main repository is out of reach"].firstMatch
        XCTAssertTrue(reason.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["new-send"].firstMatch.isEnabled)
        keep(app, "move-offline")
    }

    private func checkCopy(_ sample: String, _ expected: String?) {
        let app = replacement(sample)
        app.buttons["new-send"].firstMatch.tap()
        let status = app.staticTexts["Copying the main repository"].firstMatch
        XCTAssertTrue(status.waitForExistence(timeout: 5))
        let subtitle = app.descendants(matching: .any)["session-subtitle"].firstMatch
        XCTAssertEqual(subtitle.label, "MacBook Pro")
        let count = app.staticTexts["topic-copy-bytes"].firstMatch
        if let expected {
            XCTAssertTrue(count.waitForExistence(timeout: 5))
            XCTAssertEqual(count.label, expected)
        } else {
            XCTAssertFalse(count.exists)
        }
        XCTAssertEqual(app.progressIndicators["Copying the main repository"].exists, sample == "total")
        keep(app, "copy-" + sample)
    }

    func testTopicCopyStarting() { checkCopy("starting", nil) }
    func testTopicCopyBytes() { checkCopy("bytes", "2 MB") }
    func testTopicCopyTotal() { checkCopy("total", "2 MB / 5 MB") }

    func testTopicCopyFailure() {
        let app = replacement("copyFailure")
        let field = app.descendants(matching: .any)["new-prompt"].firstMatch
        let draft = field.value as? String
        XCTAssertFalse((draft ?? "").isEmpty)
        app.buttons["new-send"].firstMatch.tap()
        let message = failure(in: app)
        XCTAssertTrue(message.waitForExistence(timeout: 5))
        XCTAssertTrue(message.label.contains("files changed during the copy"))
        XCTAssertEqual(field.value as? String, draft)
        XCTAssertTrue(app.buttons["new-send"].firstMatch.isEnabled)
        keep(app, "copy-failure")
    }

    func testTopicReplaceSuccess() {
        let app = replacement("success")
        app.buttons["new-send"].firstMatch.tap()
        let tree = app.buttons["topic-tree"].firstMatch
        XCTAssertTrue(tree.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["new-send"].exists)
        tree.tap()
        let main = app.buttons.matching(identifier: "topic-session").firstMatch
        XCTAssertTrue(main.waitForExistence(timeout: 5))
        XCTAssertTrue(main.label.hasPrefix("Main conversation,"), main.label)
        XCTAssertTrue(main.label.hasSuffix("MacBook Pro · Billing export"), main.label)
        XCTAssertFalse(main.isSelected)
        keep(app, "replaced")
    }
}
