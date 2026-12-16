import CoveKit
import XCTest

@testable import Cove

final class ComposerStripTests: XCTestCase {
    func testReadOnlyMessages() {
        XCTAssertEqual(
            SessionPromptRestriction.versionUnknown.sentence,
            String(localized: "Read-only. The agent version could not be identified."))
        XCTAssertEqual(
            SessionPromptRestriction.untestedVersion.sentence,
            String(localized: "Read-only. This agent version has not been tested."))
        XCTAssertEqual(SessionPromptRestriction.readOnly.sentence, String(localized: "This session is read-only"))
    }
}
