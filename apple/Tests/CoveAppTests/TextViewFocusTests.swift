import SwiftUI
import UIKit
import XCTest

@testable import Cove

@MainActor
final class TextViewFocusTests: XCTestCase {
    private func show<Content: View>(_ host: UIHostingController<Content>) throws -> UIWindow {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = host
        window.makeKeyAndVisible()
        window.layoutIfNeeded()
        return window
    }

    private func editor(in view: UIView) -> UITextView? {
        if let editor = view as? UITextView { return editor }
        for child in view.subviews {
            if let editor = editor(in: child) { return editor }
        }
        return nil
    }

    private func nextUpdate() async {
        await withCheckedContinuation { continuation in
            DispatchQueue.main.async { continuation.resume() }
        }
    }

    func testDraftChangesFocusOnlyAfterRendering() async throws {
        func draft(_ focused: Bool) -> SessionDraftField {
            SessionDraftField(
                text: .constant("draft"), selection: .constant(nil), composing: .constant(false),
                focused: .constant(focused), placeholder: "", maxLines: 3, completionCount: 0,
                submitSlash: false, onKey: { _ in })
        }
        let host = UIHostingController(rootView: draft(false))
        let window = try show(host)
        defer { window.isHidden = true }
        let view = try XCTUnwrap(editor(in: host.view))
        func render(_ focused: Bool) {
            host.rootView = draft(focused)
            host.view.setNeedsLayout()
            host.view.layoutIfNeeded()
        }
        render(true)
        XCTAssertFalse(view.isFirstResponder)
        render(false)
        await nextUpdate()
        XCTAssertFalse(view.isFirstResponder)
        render(true)
        XCTAssertFalse(view.isFirstResponder)
        await nextUpdate()
        XCTAssertTrue(view.isFirstResponder)
        render(false)
        XCTAssertTrue(view.isFirstResponder)
        await nextUpdate()
        XCTAssertFalse(view.isFirstResponder)
        render(true)
        window.rootViewController = UIViewController()
        await nextUpdate()
        XCTAssertNil(view.window)
        XCTAssertFalse(view.isFirstResponder)
    }

    func testPendingFocusIsDiscardedEvenIfTheEditorRejoinsTheWindow() async throws {
        let window = try show(UIHostingController(rootView: EmptyView()))
        defer { window.isHidden = true }
        // Keep SwiftUI from issuing fresh focus requests during the move.
        let editor = DraftTextView()
        window.addSubview(editor)
        editor.requestFocus { true }
        editor.removeFromSuperview()
        XCTAssertNil(editor.window)
        window.addSubview(editor)
        await nextUpdate()
        XCTAssertFalse(editor.isFirstResponder)
    }

    func testFileFocusOnAttachmentAndConflictIsDeferred() async throws {
        func file(_ conflict: Bool) -> FileTextEditor {
            FileTextEditor(text: .constant("file"), locked: false, conflict: conflict)
        }
        let host = UIHostingController(rootView: file(false))
        let window = try show(host)
        defer { window.isHidden = true }
        let view = try XCTUnwrap(editor(in: host.view))
        XCTAssertFalse(view.isFirstResponder)
        await nextUpdate()
        XCTAssertTrue(view.isFirstResponder)
        host.rootView = file(true)
        host.view.setNeedsLayout()
        host.view.layoutIfNeeded()
        XCTAssertTrue(view.isFirstResponder)
        await nextUpdate()
        XCTAssertFalse(view.isFirstResponder)
    }
}
