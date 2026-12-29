import CoveKit
import SwiftUI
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

    /// With the first letter “Queue” appears, and the composer stays as high as it was.
    @MainActor func testTheFirstLetterDoesNotMakeTheComposerHigher() throws {
        let mode = SessionConfigOption(
            id: "mode", category: .mode, label: "Permission mode", value: "bypass",
            choices: [.init(value: "bypass", label: "Bypass permissions", fullAccess: true)], settable: true)
        func height(_ width: CGFloat, written: Bool, size: DynamicTypeSize = .large) throws -> CGFloat {
            let row = ComposerConfigPills(
                config: ComposerConfig(options: [mode]), menu: ModelMenu(),
                selection: ModelSelection(service: nil, model: "claude-opus-5-6", effort: "xhigh"), launch: false,
                waitsForTurn: false, onSelect: { _, _ in }, onSelectModel: { _ in },
                queue: written ? ComposerQueueButton(enabled: true) {} : nil
            ) {
                ComposerAttachMenu(picker: .constant(nil))
            } trailing: {
                ComposerRoundButton(systemImage: "stop.fill", enabled: true) {}
            }
            .frame(width: width)
            .background(CoveTheme.Colors.surface)
            .environment(\.dynamicTypeSize, size)
            let renderer = ImageRenderer(content: row)
            renderer.scale = 3
            let image = try XCTUnwrap(renderer.uiImage)
            let picture = XCTAttachment(image: image)
            picture.name = "composer-\(Int(width))-\(written ? "written" : "empty")-\(size)"
            picture.lifetime = .keepAlways
            add(picture)
            return image.size.height
        }
        // Inside the composer on phones 375, 393 and 440 wide; on the narrowest this name takes a second row.
        for width: CGFloat in [335, 353, 400] {
            let empty = try height(width, written: false)
            if width > 335 { XCTAssertEqual(empty, CoveTheme.Size.hit, accuracy: 1, "\(width)") }
            XCTAssertEqual(try height(width, written: true), empty, "\(width)")
        }
        XCTAssertEqual(
            try height(353, written: true, size: .accessibility3),
            try height(353, written: false, size: .accessibility3))
    }
}
