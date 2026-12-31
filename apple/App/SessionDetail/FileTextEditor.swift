import SwiftUI
import UIKit

/// Code is literal: never replace quotes and dashes, or autocorrect identifiers.
struct FileTextEditor: UIViewRepresentable {
    @Binding var text: String
    let locked: Bool
    let conflict: Bool

    func makeCoordinator() -> Coordinator { Coordinator(text: $text) }

    func makeUIView(context: Context) -> CodeTextView {
        let view = CodeTextView()
        view.backgroundColor = .clear
        view.text = text
        view.textContainerInset = UIEdgeInsets(
            top: CoveTheme.Space.s1, left: CoveTheme.Space.s1Half,
            bottom: CoveTheme.Space.s2, right: CoveTheme.Space.s1Half)
        view.textContainer.widthTracksTextView = true
        view.textContainer.lineBreakMode = .byCharWrapping
        view.keyboardDismissMode = .interactive
        view.autocorrectionType = .no
        view.autocapitalizationType = .none
        view.smartDashesType = .no
        view.smartQuotesType = .no
        view.smartInsertDeleteType = .no
        view.spellCheckingType = .no
        view.adjustsFontForContentSizeCategory = true
        view.isFindInteractionEnabled = true
        view.delegate = context.coordinator
        return view
    }

    func updateUIView(_ view: CodeTextView, context: Context) {
        let size = UIFont.preferredFont(forTextStyle: .footnote, compatibleWith: view.traitCollection).pointSize
        view.font = .monospacedSystemFont(ofSize: size, weight: .regular)
        view.textColor = UIColor(CoveTheme.Colors.text)
        view.tintColor = UIColor(CoveTheme.Colors.accent)
        if view.markedTextRange == nil, view.text != text { view.text = text }
        view.isEditable = !locked
        view.conflict = conflict
    }

    final class Coordinator: NSObject, UITextViewDelegate {
        let text: Binding<String>
        init(text: Binding<String>) { self.text = text }
        func textViewDidChange(_ view: UITextView) {
            text.wrappedValue = view.text
        }
    }
}

final class CodeTextView: DeferredFocusTextView {
    var conflict = false {
        didSet {
            if conflict && !oldValue {
                requestFocus { [weak self] in self?.conflict == true ? false : nil }
            }
        }
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil, !conflict { requestFocus { true } }
    }
}
