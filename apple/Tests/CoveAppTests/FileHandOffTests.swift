import XCTest

@testable import Cove

final class FileHandOffTests: XCTestCase {
    @MainActor func testOpeningAProgramExplainsTheRestrictionWithoutDownloading() {
        for name in ["setup.pkg", "run.sh", "start.command"] {
            let action = FileHandOff(name: name) {
                XCTFail("A blocked open must not transfer a copy.")
                return nil
            }
            action.start(.open)
            XCTAssertTrue(action.restricted)
            XCTAssertNotNil(action.notice)
            XCTAssertNil(action.busy)
            XCTAssertNil(action.openIn)
        }
    }

    @MainActor func testOpeningActiveDocumentsWaitsForConfirmation() {
        for name in ["report.html", "index.HTM", "outline.xhtml", "picture.SVG"] {
            let action = FileHandOff(name: name) {
                XCTFail("No transfer before confirmation.")
                return nil
            }
            action.start(.open)
            XCTAssertTrue(action.confirmPage)
            XCTAssertNil(action.busy)
            XCTAssertNil(action.openIn)
        }
    }
}
