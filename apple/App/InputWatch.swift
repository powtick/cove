import SwiftUI
import UIKit

/// Tells of every touch, scroll and typed character in the window, and takes none of them from where it goes.
struct InputWatch: UIViewRepresentable {
    let onInput: () -> Void

    func makeUIView(context: Context) -> Watcher { Watcher() }

    func updateUIView(_ view: Watcher, context: Context) { view.events.onInput = onInput }

    final class Watcher: UIView {
        let events = Events()

        init() {
            super.init(frame: .zero)
            isUserInteractionEnabled = false
            // The keyboard is a window of its own.
            for name in [UITextView.textDidChangeNotification, UITextField.textDidChangeNotification] {
                NotificationCenter.default.addObserver(self, selector: #selector(typed), name: name, object: nil)
            }
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            events.view?.removeGestureRecognizer(events)
            window?.addGestureRecognizer(events)
        }

        @objc private func typed() { events.onInput() }
    }

    /// Hears of each event before any recognizer gets it, and turns it down.
    final class Events: UIGestureRecognizer {
        var onInput: () -> Void = {}

        init() { super.init(target: nil, action: nil) }

        override func shouldReceive(_ event: UIEvent) -> Bool {
            onInput()
            return false
        }
    }
}
