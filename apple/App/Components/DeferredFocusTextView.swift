import UIKit

/// UIKit asks SwiftUI for its responder graph synchronously. Let the current view update finish first.
class DeferredFocusTextView: UITextView {
    private var pendingFocus: (() -> Bool?)?

    func requestFocus(_ target: @escaping () -> Bool?) {
        guard let focus = target(), focus != isFirstResponder else {
            pendingFocus = nil
            return
        }
        let scheduled = pendingFocus != nil
        pendingFocus = target
        guard !scheduled else { return }
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            let request = pendingFocus
            pendingFocus = nil
            guard window != nil, let focus = request?(), focus != isFirstResponder else { return }
            if focus {
                if isEditable { becomeFirstResponder() }
            } else {
                resignFirstResponder()
            }
        }
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window == nil { pendingFocus = nil }
    }
}
