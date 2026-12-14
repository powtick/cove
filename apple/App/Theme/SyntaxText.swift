import CoveKit
import HighlightSwift
import SwiftUI

struct SyntaxText: View {
    let code: String
    let language: String?
    let streaming: Bool
    @Environment(\.colorScheme) private var scheme
    @State private var highlighted: (Key, AttributedString)?

    private struct Key: Equatable {
        let code: String
        let language: String?
        let dark: Bool
    }

    private static let engine = Highlight()

    static func highlight(_ code: String, language: String, dark: Bool) async -> AttributedString? {
        let css = CoveTheme.syntaxCSS(dark: dark)
        return try? await engine.attributedText(code, language: language, colors: .custom(css: css))
    }

    var body: some View {
        let key = Key(
            code: code, language: MarkdownOutline.highlightLanguage(language, code: code, streaming: streaming),
            dark: scheme == .dark)
        Group {
            if let highlighted, highlighted.0 == key {
                Text(highlighted.1)
            } else {
                Text(verbatim: code)
            }
        }
        .task(id: key, priority: .utility) {
            guard let alias = key.language, highlighted?.0 != key else { return }
            if let text = await Self.highlight(key.code, language: alias, dark: key.dark), !Task.isCancelled {
                highlighted = (key, text)
            }
        }
    }
}
