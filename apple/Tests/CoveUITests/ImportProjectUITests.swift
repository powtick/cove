import XCTest

extension TopicsUITests {
    private var importDevice: String { "0190a8f0-0000-7000-8000-000000000020" }

    private func openImport(large: Bool = false, chooseExisting: Bool = false) -> XCUIApplication {
        if UIDevice.current.userInterfaceIdiom == .pad { XCUIDevice.shared.orientation = .landscapeLeft }
        let app = XCUIApplication()
        app.launchArguments = [
            "-cove-ui-fixture", "-cove-ui-topics", "-cove-ui-topic-sample", "edit", "-ApplePersistenceIgnoreState",
            "YES",
            "-AppleLanguages", "(zh-Hans)", "-AppleLocale", "zh_CN",
        ]
        if large {
            app.launchArguments += [
                "-UIPreferredContentSizeCategoryName", UIContentSizeCategory.accessibilityExtraExtraExtraLarge.rawValue,
            ]
        }
        app.launch()
        let topic = app.buttons["new-topic"].firstMatch
        XCTAssertTrue(topic.waitForExistence(timeout: 10))
        topic.tap()
        let add = app.buttons["topic-add-repository"].firstMatch
        XCTAssertTrue(add.waitForExistence(timeout: 5))
        if !add.isHittable { app.buttons["topic-new-session"].firstMatch.swipeUp() }
        add.tap()
        let start = app.buttons["topic-import-\(importDevice)"].firstMatch
        XCTAssertTrue(start.waitForExistence(timeout: 5))
        if chooseExisting {
            let row = app.buttons["topic-choice-\(importDevice)::0190a8f0-0000-7000-8000-000000000100"].firstMatch
            row.tap()
            XCTAssertTrue(waitFor { row.isSelected })
            keep(app, "repositories")
        }
        if !start.isHittable { app.collectionViews.firstMatch.swipeUp() }
        start.tap()
        XCTAssertTrue(app.textFields["import-path"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["topic-repositories-done"].firstMatch.exists)
        keep(app, "browser")
        return app
    }

    func testImportAccessibilitySize() {
        let app = openImport(large: true)
        let create = app.buttons["import-new-project"].firstMatch
        XCTAssertTrue(create.isHittable)
        XCTAssertGreaterThanOrEqual(create.frame.height, 44)
    }

    func testImportPathNavigation() {
        let app = openImport()
        let path = app.textFields["import-path"].firstMatch
        path.tap()
        path.typeText("/projects/archive\n")
        let archive = app.navigationBars["archive"]
        XCTAssertTrue(archive.waitForExistence(timeout: 5))
        archive.buttons.firstMatch.tap()
        let child = button("archive", in: app)
        XCTAssertTrue(child.waitForExistence(timeout: 5))
        XCTAssertEqual(path.value as? String, "/home/dev/code/projects")
        child.tap()
        XCTAssertTrue(archive.waitForExistence(timeout: 5))
        XCTAssertEqual(path.value as? String, "/home/dev/code/projects/archive")
        path.tap()
        path.typeText("/unsubmitted")
        // design-lint: allow H14 Localized UI action
        app.buttons["使用当前目录"].firstMatch.tap()
        let choice = app.buttons["topic-choice-\(importDevice)::docs"].firstMatch
        XCTAssertTrue(choice.waitForExistence(timeout: 5))
        XCTAssertTrue(waitFor { choice.isSelected })
        XCTAssertFalse(choice.label.contains("unsubmitted"))
    }

    func testImportPathAndCreate() {
        let app = openImport(chooseExisting: true)
        let path = app.textFields["import-path"].firstMatch
        XCTAssertEqual(path.value as? String, "/home/dev/code")
        path.tap()
        path.typeText("/projects\n")
        let child = button("archive", in: app)
        XCTAssertTrue(child.waitForExistence(timeout: 5))
        XCTAssertEqual(path.value as? String, "/home/dev/code/projects")
        path.tap()
        path.typeText("/missing\n")
        // design-lint: allow H14 Localized UI assertion
        let missing = app.staticTexts["无法打开文件夹：文件夹不存在"].firstMatch
        XCTAssertTrue(missing.waitForExistence(timeout: 5))
        XCTAssertTrue(child.exists)
        XCTAssertEqual(path.value as? String, "/home/dev/code/projects/missing")
        keep(app, "missing")
        let create = app.buttons["import-new-project"].firstMatch
        create.tap()
        let alert = app.alerts.firstMatch
        let name = alert.textFields.firstMatch
        XCTAssertTrue(name.waitForExistence(timeout: 5))
        // design-lint: allow H14 Localized UI assertion
        let confirm = alert.buttons["创建"].firstMatch
        XCTAssertFalse(confirm.isEnabled)
        name.typeText("archive")
        confirm.tap()
        // design-lint: allow H14 Localized UI assertion
        let collision = app.staticTexts["无法新建项目：已有同名文件或文件夹"].firstMatch
        XCTAssertTrue(collision.waitForExistence(timeout: 5))
        XCTAssertEqual(path.value as? String, "/home/dev/code/projects")
        create.tap()
        XCTAssertTrue(name.waitForExistence(timeout: 5))
        XCTAssertEqual(name.value as? String, "archive")
        name.typeText("-2027")
        keep(app, "new-project")
        confirm.tap()
        let selected = app.buttons["topic-choice-\(importDevice)::created"].firstMatch
        XCTAssertTrue(selected.waitForExistence(timeout: 5))
        XCTAssertTrue(waitFor { selected.isSelected })
        XCTAssertTrue(selected.label.contains("2027"))
        app.buttons["topic-repositories-done"].firstMatch.tap()
        let row = app.descendants(matching: .any)["topic-selected-\(importDevice)::created"].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 5))
        XCTAssertTrue(row.label.contains("/home/dev/code/projects/"))
    }
}
