import CoveKit
import SwiftUI
import UIKit
import WebKit

/// The file page's rendered views (design/files.md §7): a Markdown document, a CSV or TSV table, a JSON tree and a
/// static HTML or SVG page. Each draws from the text the page already read; none reaches anything else.

/// A Markdown file as a document, typeset as the conversation. Its links go through `onLink` with the link as
/// written: a heading (`#install`) scrolls here, anything else opens from the document's own folder.
struct FileDocumentView: View {
    let text: String
    let anchor: String?
    let onLink: (String) -> Void
    @State private var target: String?

    /// The document cut at its headings, each piece with its heading's GitHub anchor.
    private var sections: [(id: String, markdown: String)] {
        var seen: [String: Int] = [:]
        let headings = MarkdownOutline.tableOfContents(text)
        return MarkdownOutline.sections(text).map { section in
            guard let heading = headings.first(where: { $0.id == section.id }) else {
                return (section.id, section.markdown)
            }
            return (FileLinks.slug(heading.text, seen: &seen), section.markdown)
        }
    }

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    ForEach(sections, id: \.id) { section in
                        ChatMarkdownView(markdown: section.markdown).id(section.id)
                    }
                }
                .padding(.horizontal, CoveTheme.Space.s2)
                .padding(.vertical, CoveTheme.Space.s1)
            }
            .onChange(of: target, initial: true) {
                guard let target = target ?? anchor else { return }
                proxy.scrollTo(target.lowercased(), anchor: .top)
                self.target = nil
            }
        }
        .environment(
            \.openURL,
            OpenURLAction { url in
                guard let link = SessionFileLink.carried(url) else {
                    return ["https", "http", "mailto"].contains(url.scheme?.lowercased() ?? "")
                        ? .systemAction : .discarded
                }
                if link.hasPrefix("#") {
                    target = String(link.dropFirst())
                } else {
                    onLink(link)
                }
                return .handled
            })
    }
}

/// A CSV or TSV file as a table: the first line as its header, row numbers, scrolling both ways, a page at a time.
struct FileTableView: View {
    let table: FileFormats.Table
    @State private var shown = FileFormats.tablePage

    var body: some View {
        let header = table.rows.first ?? []
        let body = Array(table.rows.dropFirst())
        ScrollView([.horizontal, .vertical]) {
            Grid(alignment: .leading, horizontalSpacing: 0, verticalSpacing: 0) {
                GridRow {
                    cell("", number: true)
                    ForEach(0..<table.width, id: \.self) { column in
                        cell(column < header.count ? header[column] : "", header: true)
                    }
                }
                ForEach(Array(body.prefix(shown).enumerated()), id: \.offset) { index, row in
                    GridRow {
                        cell(String(index + 1), number: true)
                        ForEach(0..<table.width, id: \.self) { column in
                            cell(column < row.count ? row[column] : "")
                        }
                    }
                }
            }
            .textSelection(.enabled)
            if body.count > shown {
                Button(String(localized: "Show \(min(FileFormats.tablePage, body.count - shown)) more rows")) {
                    shown += FileFormats.tablePage
                }
                .font(CoveTheme.Typography.footnote)
                .frame(minHeight: CoveTheme.Size.hit)
                .padding(.horizontal, CoveTheme.Space.s2)
            } else if table.cut {
                Text("The first \(table.rows.count) rows")
                    .font(CoveTheme.Typography.footnote)
                    .foregroundStyle(CoveTheme.Colors.text3)
                    .padding(CoveTheme.Space.s2)
            }
        }
    }

    private func cell(_ text: String, header: Bool = false, number: Bool = false) -> some View {
        Text(verbatim: text)
            .font(
                number
                    ? CoveTheme.Typography.code
                    : header ? CoveTheme.Typography.footnoteMedium : CoveTheme.Typography.footnote
            )
            .foregroundStyle(number ? CoveTheme.Colors.text3 : CoveTheme.Colors.text)
            .lineLimit(1)
            .frame(maxWidth: CoveTheme.Size.file, alignment: number ? .trailing : .leading)
            .padding(.horizontal, CoveTheme.Space.s1)
            .padding(.vertical, CoveTheme.Space.tight)
            .overlay(alignment: .bottom) {
                Rectangle().fill(CoveTheme.Colors.hair).frame(height: CoveTheme.Size.hairline)
            }
    }
}

/// A JSON file as a tree: objects and arrays fold, the first two levels open.
struct FileJSONView: View {
    let value: FileFormats.JSONValue

    var body: some View {
        ScrollView {
            JSONNode(key: nil, value: value, depth: 0)
                .font(CoveTheme.Typography.code)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(CoveTheme.Space.s2)
        }
    }
}

private struct JSONNode: View {
    let key: String?
    let value: FileFormats.JSONValue
    let depth: Int
    @State private var open: Bool?

    private var children: [(key: String, value: FileFormats.JSONValue)]? {
        switch value {
        case .object(let pairs): pairs
        case .array(let items): items.enumerated().map { (String($0.offset), $0.element) }
        default: nil
        }
    }

    var body: some View {
        if let children {
            let expanded = open ?? (depth < 2)
            VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
                Button {
                    open = !expanded
                } label: {
                    HStack(spacing: CoveTheme.Space.tight) {
                        Image(systemName: expanded ? "chevron.down" : "chevron.right")
                            .foregroundStyle(CoveTheme.Colors.text3)
                        label
                        if !expanded {
                            Text("\(children.count) items").foregroundStyle(CoveTheme.Colors.text3)
                        }
                    }
                    .frame(minHeight: CoveTheme.Size.hit / 2)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityValue(expanded ? Text("Expanded") : Text("Collapsed"))
                if expanded {
                    ForEach(children.prefix(200), id: \.key) { child in
                        JSONNode(key: child.key, value: child.value, depth: depth + 1)
                    }
                    .padding(.leading, CoveTheme.Space.s2)
                }
            }
        } else {
            HStack(alignment: .firstTextBaseline, spacing: CoveTheme.Space.tight) {
                label
                Text(verbatim: scalar).foregroundStyle(CoveTheme.Colors.text)
            }
        }
    }

    @ViewBuilder private var label: some View {
        if let key { Text(verbatim: "\(key):").foregroundStyle(CoveTheme.Colors.text2) }
    }

    private var scalar: String {
        switch value {
        case .string(let text): "\"\(text)\""
        case .number(let text): text
        case .bool(let flag): flag ? "true" : "false"
        default: "null"
        }
    }
}

/// An HTML page (or an SVG as a picture) shown read-only: JavaScript off, every request blocked by a content rule
/// but `data:`, no navigation, no pop-ups, no link previews, nothing stored. Nothing beside the file is read.
struct SafePageView: UIViewRepresentable {
    let html: String

    /// Blocks every load but `data:` (the page's own inline pictures).
    private static let rules = """
        [{"trigger":{"url-filter":".*"},"action":{"type":"block"}},
         {"trigger":{"url-filter":"^data:"},"action":{"type":"ignore-previous-rules"}}]
        """

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.defaultWebpagePreferences.allowsContentJavaScript = false
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
        configuration.dataDetectorTypes = []
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.navigationDelegate = context.coordinator
        view.uiDelegate = context.coordinator
        view.allowsLinkPreview = false
        view.isOpaque = false
        context.coordinator.load(html, into: view)
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {
        context.coordinator.load(html, into: view)
    }

    @MainActor final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        private var loaded: String?

        /// Loads only once the blocking rule is in place, so the page never gets a moment to reach out.
        func load(_ html: String, into view: WKWebView) {
            guard loaded != html else { return }
            loaded = html
            WKContentRuleListStore.default().compileContentRuleList(
                forIdentifier: "cove.file-page", encodedContentRuleList: SafePageView.rules
            ) { [weak view] list, _ in
                guard let view, let list else { return }
                MainActor.assumeIsolated {
                    view.configuration.userContentController.removeAllContentRuleLists()
                    view.configuration.userContentController.add(list)
                    view.loadHTMLString(html, baseURL: nil)
                }
            }
        }

        func webView(
            _ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
            decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void
        ) {
            // The page itself (about:blank) loads; no link, form or redirect goes anywhere.
            let initial = action.navigationType == .other && action.request.url?.absoluteString == "about:blank"
            decisionHandler(initial ? .allow : .cancel)
        }

        func webView(
            _ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
            for action: WKNavigationAction, windowFeatures: WKWindowFeatures
        ) -> WKWebView? { nil }
    }

    /// An SVG file as a picture: drawn by an `<img>`, where an SVG never runs its scripts or loads anything.
    static func picture(svg: String) -> String {
        let data = Data(svg.utf8).base64EncodedString()
        return """
            <!doctype html><meta name="viewport" content="width=device-width"><style>html,body{margin:0;height:100%}\
            body{display:flex;align-items:center;justify-content:center}img{max-width:100%;max-height:100%}</style>\
            <img src="data:image/svg+xml;base64,\(data)">
            """
    }
}
