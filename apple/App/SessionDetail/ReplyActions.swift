import CoveKit
import SwiftUI
import UIKit

// Copying a reply on a phone (components §6 “Reply body”): its long-press menu and “Select Text”.

/// A turn's reply handed to “Select Text”.
struct ReplyText: Identifiable, Hashable {
    /// The turn's ID.
    let id: String
    let markdown: String
}

extension EnvironmentValues {
    /// Opens “Select Text” on a turn's reply; set by the session page.
    @Entry var selectReplyText: ConversationAction<ReplyText>?
}

/// A reply's long-press menu: copy the turn's whole reply, or select across its paragraphs.
struct ReplyMenu: View {
    let reply: ReplyText
    @Environment(\.selectReplyText) private var selectReplyText

    var body: some View {
        let reply = reply
        Button {
            UIPasteboard.general.string = reply.markdown
        } label: {
            Label("Copy", systemImage: "doc.on.doc")
        }
        if let selectReplyText {
            Button {
                selectReplyText(reply)
            } label: {
                Label("Select Text", systemImage: "selection.pin.in.out")
            }
        }
    }
}

/// “Select Text”: the whole reply as one selectable text, so a selection can cross paragraphs, which SwiftUI's text
/// selection cannot (it stops at the end of one `Text`).
struct ReplyTextSheet: View {
    let reply: ReplyText
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            SelectableReplyText(text: reply.markdown)
                .background(CoveTheme.Colors.win)
                .navigationTitle("Select Text")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Done") { dismiss() }
                    }
                }
        }
    }
}

/// UIKit's text view, read-only and selectable, in the reply's type and color.
private struct SelectableReplyText: UIViewRepresentable {
    let text: String

    func makeUIView(context: Context) -> UITextView {
        let view = UITextView()
        view.isEditable = false
        view.isSelectable = true
        view.backgroundColor = .clear
        view.adjustsFontForContentSizeCategory = true
        view.font = UIFont.preferredFont(forTextStyle: .body, compatibleWith: view.traitCollection)
        view.textColor = UIColor(CoveTheme.Colors.prose)
        view.tintColor = UIColor(CoveTheme.Colors.accent)
        view.textContainer.lineFragmentPadding = 0
        view.textContainerInset = UIEdgeInsets(
            top: CoveTheme.Space.s2, left: CoveTheme.Space.s2, bottom: CoveTheme.Space.s2, right: CoveTheme.Space.s2)
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) {
        if view.text != text { view.text = text }
    }
}
