import SwiftUI
import UIKit

/// A growing text view exposes the exact caret and the input method's marked range.
struct SessionDraftField: UIViewRepresentable {
    @Binding var text: String
    @Binding var selection: NSRange?
    @Binding var composing: Bool
    @Binding var focused: Bool
    let placeholder: String
    let maxLines: Int
    let completionCount: Int
    let submitSlash: Bool
    let onKey: (KeyEquivalent) -> Void
    @Environment(\.isEnabled) private var enabled

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> DraftTextView {
        let view = DraftTextView()
        view.backgroundColor = .clear
        view.textContainerInset = .zero
        view.textContainer.lineFragmentPadding = 0
        view.adjustsFontForContentSizeCategory = true
        view.delegate = context.coordinator
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        return view
    }

    func updateUIView(_ view: DraftTextView, context: Context) {
        let coordinator = context.coordinator
        coordinator.field = self
        coordinator.updating = true
        defer { coordinator.updating = false }
        view.font = UIFont.preferredFont(forTextStyle: .body, compatibleWith: view.traitCollection)
        view.textColor = UIColor(CoveTheme.Colors.text)
        view.tintColor = UIColor(CoveTheme.Colors.accent)
        view.isEditable = enabled
        view.accessibilityLabel = placeholder
        view.onKey = onKey
        view.suggesting = completionCount > 0
        view.submitSlash = submitSlash
        if view.markedTextRange == nil, view.text != text {
            view.text = text
            let end = text.utf16.count
            view.selectedRange =
                selection.flatMap { NSMaxRange($0) <= end ? $0 : nil }
                ?? NSRange(location: end, length: 0)
            view.scrollRangeToVisible(view.selectedRange)
        }
        if focused && enabled && !view.isFirstResponder { view.becomeFirstResponder() }
        if !focused && view.isFirstResponder { view.resignFirstResponder() }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: DraftTextView, context: Context) -> CGSize? {
        guard let width = proposal.width, let font = uiView.font else { return nil }
        let fitting = uiView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude))
        return CGSize(
            width: width, height: ceil(min(max(font.lineHeight, fitting.height), font.lineHeight * CGFloat(maxLines))))
    }

    final class Coordinator: NSObject, UITextViewDelegate {
        var field: SessionDraftField
        var updating = false
        init(_ field: SessionDraftField) { self.field = field }

        func textViewDidBeginEditing(_ view: UITextView) {
            guard !updating else { return }
            field.focused = true
            sync(view)
        }

        func textViewDidEndEditing(_ view: UITextView) {
            guard !updating else { return }
            field.focused = false
            sync(view)
        }

        func textViewDidChange(_ view: UITextView) { sync(view) }
        func textViewDidChangeSelection(_ view: UITextView) { sync(view) }

        private func sync(_ view: UITextView) {
            guard !updating else { return }
            field.composing = view.markedTextRange != nil
            field.selection = view.selectedRange
            if field.text != view.text { field.text = view.text }
        }
    }
}

final class DraftTextView: UITextView {
    var suggesting = false
    var submitSlash = false
    var onKey: ((KeyEquivalent) -> Void)?

    /// Only intercept bare hardware keys while there is an action for them.
    override var keyCommands: [UIKeyCommand]? {
        guard markedTextRange == nil, suggesting || submitSlash else { return super.keyCommands }
        let keys =
            suggesting
            ? [UIKeyCommand.inputUpArrow, UIKeyCommand.inputDownArrow, "\r", "\t", UIKeyCommand.inputEscape] : ["\r"]
        return keys.map { input in
            let command = UIKeyCommand(input: input, modifierFlags: [], action: #selector(complete(_:)))
            command.wantsPriorityOverSystemBehavior = true
            return command
        }
    }

    @objc private func complete(_ command: UIKeyCommand) {
        guard markedTextRange == nil else { return }
        switch command.input {
        case UIKeyCommand.inputUpArrow: onKey?(.upArrow)
        case UIKeyCommand.inputDownArrow: onKey?(.downArrow)
        case UIKeyCommand.inputEscape: onKey?(.escape)
        case "\t": onKey?(.tab)
        default: onKey?(.return)
        }
    }
}
