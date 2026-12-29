import SwiftUI
import UIKit

/// Lights the row under the finger in every system menu of the window. A system menu only glows where it is touched
/// and closes at once, so it does not show which row was taken.
struct MenuTouch: UIViewRepresentable {
    func makeUIView(context: Context) -> Host { Host() }

    func updateUIView(_ view: Host, context: Context) {}

    final class Host: UIView {
        private let touches = Touches()

        init() {
            super.init(frame: .zero)
            isUserInteractionEnabled = false
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            touches.view?.removeGestureRecognizer(touches)
            window?.addGestureRecognizer(touches)
        }
    }

    /// Follows the finger and never recognizes anything, so every touch goes where it would go without it.
    final class Touches: UIGestureRecognizer, UIGestureRecognizerDelegate {
        private weak var row: UIView?
        private var wash: UIView?

        init() {
            super.init(target: nil, action: nil)
            cancelsTouchesInView = false
            delaysTouchesEnded = false
            delegate = self
        }

        func gestureRecognizer(
            _ recognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer
        ) -> Bool { true }

        override func canPrevent(_ other: UIGestureRecognizer) -> Bool { false }

        override func canBePrevented(by other: UIGestureRecognizer) -> Bool { false }

        override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) { follow(touches) }

        override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) { follow(touches) }

        override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) { state = .failed }

        override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) { state = .failed }

        /// The menu closes with its row still lit; one that stays, with a submenu open, fades back.
        override func reset() {
            super.reset()
            let wash = wash
            self.wash = nil
            row = nil
            // motion: Press on iPhone and iPad
            UIView.animate(
                withDuration: UIAccessibility.isReduceMotionEnabled ? 0 : CoveTheme.Motion.base,
                delay: CoveTheme.Motion.quick, options: .curveEaseOut
            ) {
                wash?.alpha = 0
            } completion: { _ in
                wash?.removeFromSuperview()
            }
        }

        private func follow(_ touches: Set<UITouch>) {
            guard let window = view as? UIWindow, let touch = touches.first else { return }
            let found = MenuTouch.row(at: touch.location(in: window), in: window)
            guard found !== row else { return }
            wash?.removeFromSuperview()
            wash = nil
            row = found
            guard let found else { return }
            let wash = UIView(frame: found.bounds.insetBy(dx: CoveTheme.Space.s1, dy: 0))
            wash.backgroundColor = UIColor(CoveTheme.Colors.press)
            wash.layer.cornerRadius = min(wash.bounds.height / 2, CoveTheme.Radius.menuTouch)
            wash.layer.cornerCurve = .continuous
            wash.isUserInteractionEnabled = false
            wash.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            found.insertSubview(wash, at: 0)
            self.wash = wash
        }
    }
}

extension MenuTouch {
    /// A menu's rows are cells of a collection view, told from a list's by the name of their class. Should a later iOS
    /// build its menus differently, none is found and nothing is lit.
    static func row(at point: CGPoint, in window: UIWindow) -> UIView? {
        var view = window.hitTest(point, with: nil)
        while let current = view, !(current is UICollectionViewCell) { view = current.superview }
        guard let view, String(describing: type(of: view)).contains("ContextMenu"), isEnabled(view) else { return nil }
        return view
    }

    /// A row that can't be chosen has a faint title, and says so nowhere else.
    private static func isEnabled(_ row: UIView) -> Bool {
        guard let title = firstLabel(in: row) else { return true }
        return title.textColor.resolvedColor(with: title.traitCollection).cgColor.alpha > CoveTheme.Opacity.disabled
    }

    private static func firstLabel(in view: UIView) -> UILabel? {
        if let label = view as? UILabel { return label }
        for part in view.subviews {
            if let label = firstLabel(in: part) { return label }
        }
        return nil
    }
}
