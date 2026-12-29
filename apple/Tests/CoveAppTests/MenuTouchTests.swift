import UIKit
import XCTest

@testable import Cove

/// The row under the finger is found inside UIKit's own menu views, which a later iOS may build differently.
@MainActor
final class MenuTouchTests: XCTestCase {
    func testTheRowsOfASystemMenuAreFound() async throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        let page = UIViewController()
        let button = UIButton(type: .system)
        button.setTitle("Menu", for: .normal)
        button.frame = CGRect(x: 40, y: 200, width: 120, height: 44)
        button.showsMenuAsPrimaryAction = true
        button.menu = UIMenu(children: [
            UIAction(title: "Photo Library", image: UIImage(systemName: "photo")) { _ in },
            UIAction(title: "Take Photo", attributes: .disabled) { _ in },
        ])
        page.view.addSubview(button)
        window.rootViewController = page
        window.makeKeyAndVisible()
        defer { window.isHidden = true }

        XCTAssertNil(MenuTouch.row(at: button.center, in: window))
        button.performPrimaryAction()
        let open = XCTNSPredicateExpectation(
            predicate: NSPredicate { [self] _, _ in
                MainActor.assumeIsolated {
                    let titles = labels(in: window)
                    return titles.count == 2
                        && titles["Photo Library"].flatMap { MenuTouch.row(at: $0, in: window) } != nil
                }
            }, object: nil)
        await fulfillment(of: [open], timeout: 5)
        let titles = labels(in: window)
        XCTAssertNotNil(MenuTouch.row(at: try XCTUnwrap(titles["Photo Library"]), in: window))
        XCTAssertNil(MenuTouch.row(at: try XCTUnwrap(titles["Take Photo"]), in: window), "It can't be chosen")
    }

    private func labels(in window: UIWindow) -> [String: CGPoint] {
        var found: [String: CGPoint] = [:]
        func look(_ view: UIView) {
            if let label = view as? UILabel, let text = label.text, ["Photo Library", "Take Photo"].contains(text) {
                found[text] = label.convert(CGPoint(x: label.bounds.midX, y: label.bounds.midY), to: window)
            }
            view.subviews.forEach(look)
        }
        look(window)
        return found
    }
}
