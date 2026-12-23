import SwiftUI
import UIKit
import WebKit
import XCTest

@testable import Cove

/// Draws HTML files through the app's own isolated web view (`design/files.md` §7).
@MainActor
final class FileRenderViewTests: XCTestCase {
    /// What the page itself sends out: its last statement, or the error that stopped it.
    private final class PageProbe: NSObject, WKScriptMessageHandler {
        let answered = XCTestExpectation(description: "The page ran to its end or stopped with an error")
        private(set) var answer: [String: Any]?

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            guard answer == nil else { return }
            answer = message.body as? [String: Any]
            answered.fulfill()
        }
    }

    func testAPageThatUsesStorageCookiesAndHistoryWhileItStartsDraws() async throws {
        let answer = try await draw(
            """
            <!doctype html><html><head><script>
            const send = (answer) => webkit.messageHandlers.probe.postMessage(answer);
            addEventListener("error", (event) => send({ error: event.message }));
            </script></head><body><script>
            const found = [localStorage.getItem("draft"), sessionStorage.length, document.cookie];
            localStorage.setItem("size", 14);
            localStorage.theme = "dark";
            localStorage.gone = "x";
            delete localStorage.gone;
            sessionStorage.setItem("draft", "of the page");
            document.cookie = "draft=page";
            history.replaceState({ step: 1 }, "", "?step=1");
            history.pushState({ step: 2 }, "", "#two");
            document.body.textContent = "drawn";
            send({
              text: document.body.innerText, origin: window.origin, address: location.href, step: history.state.step,
              found: JSON.stringify(found), kept: JSON.stringify(Object.entries(localStorage).sort()),
              size: localStorage.getItem("size"), session: sessionStorage.draft, neighbor: "neighbor" in webkit.messageHandlers,
            });
            </script></body></html>
            """)
        if let error = answer["error"] { return XCTFail("The page stopped before it drew: \(error)") }
        XCTAssertEqual(answer["text"] as? String, "drawn")
        XCTAssertEqual(answer["found"] as? String, #"[null,0,""]"#)
        XCTAssertEqual(answer["kept"] as? String, #"[["size","14"],["theme","dark"]]"#)
        XCTAssertEqual(answer["size"] as? String, "14")
        XCTAssertEqual(answer["session"] as? String, "of the page")
        // A refused address leaves the page where it is and keeps the state.
        XCTAssertEqual(answer["address"] as? String, "about:srcdoc")
        XCTAssertEqual(answer["step"] as? Int, 2)
        // Still isolated: no origin of its own, and no way to ask the app for files.
        XCTAssertEqual(answer["origin"] as? String, "null")
        XCTAssertEqual(answer["neighbor"] as? Bool, false)
    }

    private func draw(_ html: String) async throws -> [String: Any] {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: FileRenderView(rendering: .page(html)) { _ in })
        window.isHidden = false
        defer { window.isHidden = true }
        window.layoutIfNeeded()

        // The shell is still loading, so the handler is there before the page's frame gets its document.
        let web = try XCTUnwrap(findWebView(in: window), "Missing web view")
        let probe = PageProbe()
        web.configuration.userContentController.add(probe, name: "probe")
        await fulfillment(of: [probe.answered], timeout: 20)
        return try XCTUnwrap(probe.answer)
    }

    private func findWebView(in view: UIView) -> WKWebView? {
        (view as? WKWebView) ?? view.subviews.lazy.compactMap { self.findWebView(in: $0) }.first
    }
}
