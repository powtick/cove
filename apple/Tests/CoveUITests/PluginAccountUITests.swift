import XCTest

/// The real plugin pages, driven by the in-memory event fixture on a phone or in split view.
@MainActor
final class PluginAccountUITests: XCTestCase {
    private var pad: Bool { UIDevice.current.userInterfaceIdiom == .pad }
    private func capture(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = (pad ? "ipad-" : "iphone-") + name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
    private func launch(_ style: String, one: Bool = false) -> XCUIApplication {
        continueAfterFailure = false
        if pad { XCUIDevice.shared.orientation = .landscapeLeft }
        let app = XCUIApplication()
        app.launchArguments = [
            "-cove-ui-fixture", "-cove-ui-topics", "-cove-ui-inbox", "-cove-ui-events", "-cove-ui-accounts",
            "-ApplePersistenceIgnoreState", "YES", "-AppleLanguages", "(zh-Hans)", "-AppleLocale", "zh_CN",
        ]
        if one { app.launchArguments.append("-cove-ui-one") }
        if style == "dark" { app.launchArguments.append("-cove-ui-dark") }
        if style == "largest" {
            app.launchArguments += ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]
        }
        app.launch()
        let mail = app.buttons["plugin-installed-mail"].firstMatch
        XCTAssertTrue(mail.waitForExistence(timeout: 12))
        capture(style + (one ? "-list-one" : "-list-three"))
        mail.tap()
        XCTAssertTrue(app.navigationBars.firstMatch.waitForExistence(timeout: 5))
        return app
    }

    private func reach(_ button: XCUIElement, in app: XCUIApplication) {
        for _ in 0..<6 {
            if button.exists && button.isHittable { return }
            app.collectionViews.allElementsBoundByIndex.last?.swipeUp()
        }
        XCTAssertTrue(button.isHittable)
    }
    private func check(_ style: String) {
        let first = launch(style, one: true)
        let add = first.buttons["plugin-add-account"].firstMatch
        XCTAssertTrue(add.waitForExistence(timeout: 5))
        capture(style + "-one")
        reach(add, in: first)
        add.tap()
        XCTAssertTrue(first.textFields.firstMatch.waitForExistence(timeout: 6))
        capture(style + "-login")
        first.terminate()

        let app = launch(style)
        let mail = app.buttons["plugin-event-received"].firstMatch
        XCTAssertTrue(app.staticTexts["lin@example.com"].firstMatch.waitForExistence(timeout: 6))
        capture(style + "-three")
        reach(mail, in: app)
        mail.tap()
        let picker = app.buttons["plugin-account-picker"].firstMatch
        reach(picker, in: app)
        capture(style + "-events")
        picker.tap()
        let choice = app.buttons["team@example.net"].firstMatch
        XCTAssertTrue(choice.waitForExistence(timeout: 5))
        choice.tap()
        XCTAssertTrue(choice.waitForNonExistence(timeout: 5))
        let received = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "team@example.net"))
        XCTAssertTrue(received.firstMatch.waitForExistence(timeout: 5))
        capture(style + "-filtered")
        app.terminate()
    }
    func testLight() { check("light") }
    func testDark() { check("dark") }
    func testLargest() { check("largest") }

    func testRemove() {
        let app = launch("light")
        let more = app.buttons["plugin-more-lin@example.com"].firstMatch
        XCTAssertTrue(more.waitForExistence(timeout: 6))
        more.tap()
        let remove = app.buttons["plugin-remove-account"].firstMatch
        XCTAssertTrue(remove.waitForExistence(timeout: 5))
        capture("light-menu")
        remove.tap()
        XCTAssertTrue(app.alerts.firstMatch.waitForExistence(timeout: 6))
        capture("light-remove")
    }
    func testLogs() {
        let app = launch("dark")
        let log = app.buttons["plugin-log"].firstMatch
        reach(log, in: app)
        log.tap()
        let lines = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "team@example.net"))
        XCTAssertTrue(lines.firstMatch.waitForExistence(timeout: 6))
        capture("dark-log")
    }

    func testTrial() {
        let app = launch("light")
        let tool = app.buttons["plugin-tool-folders"].firstMatch
        reach(tool, in: app)
        tool.tap()
        let trial = app.buttons["plugin-try"].firstMatch
        XCTAssertTrue(trial.waitForExistence(timeout: 6))
        XCTAssertFalse(trial.isEnabled)
        app.buttons["plugin-account-picker"].firstMatch.tap()
        app.buttons["team@example.net"].firstMatch.tap()
        XCTAssertTrue(trial.isEnabled)
        trial.tap()
        XCTAssertTrue(app.staticTexts["team@example.net"].firstMatch.waitForExistence(timeout: 6))
        capture("light-trial")
    }
}
