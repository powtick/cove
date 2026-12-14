import SwiftUI
import UIKit

/// Select the old name on entry and finish only once, including when Return resigns focus.
struct InlineTitleEditor: UIViewRepresentable {
    let title: String
    var style: UIFont.TextStyle = .headline
    let onFinish: (String?) -> Void

    func makeUIView(context: Context) -> Field {
        let field = Field()
        field.text = title
        field.delegate = field
        field.onFinish = onFinish
        field.font = .preferredFont(forTextStyle: style)
        field.adjustsFontForContentSizeCategory = true
        field.textColor = UIColor(CoveTheme.Colors.text)
        field.textAlignment = .center
        field.returnKeyType = .done
        field.accessibilityLabel = String(localized: "Rename")
        return field
    }

    func updateUIView(_ field: Field, context: Context) {
        if field.onFinish != nil {
            field.onFinish = onFinish
        }
    }

    final class Field: UITextField, UITextFieldDelegate {
        var onFinish: ((String?) -> Void)?
        private var selectedInitialTitle = false

        override func didMoveToWindow() {
            super.didMoveToWindow()
            guard window != nil, onFinish != nil else { return }
            Task { @MainActor [weak self] in
                guard let self, window != nil, onFinish != nil else { return }
                becomeFirstResponder()
            }
        }

        func textFieldDidBeginEditing(_ textField: UITextField) {
            guard !selectedInitialTitle else { return }
            selectedInitialTitle = true
            selectedTextRange = textRange(from: beginningOfDocument, to: endOfDocument)
        }

        func textFieldShouldReturn(_ textField: UITextField) -> Bool {
            resignFirstResponder()
            return false
        }

        func textFieldDidEndEditing(_ textField: UITextField) {
            finish(text)
        }

        override var keyCommands: [UIKeyCommand]? {
            let cancel = UIKeyCommand(
                input: UIKeyCommand.inputEscape, modifierFlags: [], action: #selector(cancelRename))
            cancel.wantsPriorityOverSystemBehavior = true
            return (super.keyCommands ?? []) + [cancel]
        }

        @objc private func cancelRename() {
            finish(nil)
            resignFirstResponder()
        }

        private func finish(_ editedTitle: String?) {
            let finish = onFinish
            onFinish = nil
            finish?(editedTitle)
        }
    }
}
