import WebKit
import XCTest

@testable import Cove

@MainActor
final class FileRenderFailureTests: XCTestCase {
    private final class FailedLoad: WKWebView {
        override func loadHTMLString(_ string: String, baseURL: URL?) -> WKNavigation? { nil }
    }

    func testFailedLoadReportsAfterUpdateAndDropsStaleResults() async {
        let view = FailedLoad(frame: .zero, configuration: WKWebViewConfiguration())
        let coordinator = FileRenderView.Coordinator()
        var results: [FileRendered] = []
        coordinator.onRendered = { results.append($0) }
        coordinator.draw(.page("first"), in: view)
        coordinator.draw(.page("second"), in: view)
        XCTAssertTrue(results.isEmpty)
        await withCheckedContinuation { continuation in
            DispatchQueue.main.async { continuation.resume() }
        }
        XCTAssertEqual(results, [.failed])
    }
}
