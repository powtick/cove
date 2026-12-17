import CoveKit
import SwiftUI
import UIKit
import WebKit

/// An action the conversation hands down, compared by whether it is there: its closure only pushes a page.
struct ConversationAction<Value>: Equatable {
    let run: (Value) -> Void
    func callAsFunction(_ value: Value) { run(value) }
    static func == (lhs: Self, rhs: Self) -> Bool { true }
}

extension EnvironmentValues {
    /// Opens a file of this session at a line (a tool row's path, design/files.md §6); nil while files are out of reach.
    @Entry var openSessionFile: ConversationAction<(path: String, line: Int?)>?
    /// Opens a message's attachment as its own read-only file page (design/files.md §8).
    @Entry var openAttachmentPage: ConversationAction<TimelineAttachment>?
}

/// A path in a tool row: the row's own type and color, underlined, opening the file page at its line. A deleted
/// file, or one out of reach, is only its words.
struct FilePathButton: View {
    @Environment(\.openSessionFile) private var open
    let path: String
    var line: Int?
    var deleted = false
    var font = CoveTheme.Typography.codeBold
    var color = CoveTheme.Colors.text2

    private var label: String { line.map { "\(path):\($0)" } ?? path }

    var body: some View {
        if let open, !deleted {
            Button {
                open((path, line))
            } label: {
                Text(verbatim: label).font(font).foregroundStyle(color).underline(color: CoveTheme.Colors.hair)
                    .multilineTextAlignment(.leading)
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(.isLink)
        } else {
            Text(verbatim: label).font(font).foregroundStyle(color).strikethrough(deleted)
        }
    }
}

/// The file page's rendered views (design/files.md §7): a Markdown document, a CSV or TSV table, a JSON tree and a
/// static HTML or SVG page. Each draws from the text the page already read; none reaches anything else.

/// A Markdown file as a document, typeset as the conversation, its Mermaid fences drawn. Its links go through
/// `onLink` with the link as written: a heading (`#install`) scrolls here, anything else opens from the document's own
/// folder. Pictures beside it come through `picture` as data; without one (an attachment) they stay links.
struct FileDocumentView: View {
    let text: String
    let anchor: String?
    let onLink: ((String) -> Void)?
    var picture: (@MainActor (String) async -> String?)?
    @State private var target: String?
    @State private var drawn: String?
    @State private var skipped = false

    /// The document cut at its headings, each piece with its heading's GitHub anchor.
    private func sections(_ text: String) -> [(id: String, markdown: String)] {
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
                    ForEach(sections(drawn ?? text), id: \.id) { section in
                        ChatMarkdownView(markdown: section.markdown).id(section.id)
                    }
                }
                .padding(.horizontal, CoveTheme.Space.s2)
                .padding(.vertical, CoveTheme.Space.s1)
            }
            .onChange(of: anchor, initial: true) {
                if let anchor { proxy.scrollTo(anchor.lowercased(), anchor: .top) }
            }
            .onChange(of: target) {
                guard let target else { return }
                proxy.scrollTo(target.lowercased(), anchor: .top)
                self.target = nil
            }
        }
        .environment(\.isFileDocument, true)
        .environment(\.sessionFilesEnabled, onLink != nil)
        .safeAreaInset(edge: .top) {
            if skipped { ResourceLimitNote() }
        }
        .task(id: text) {
            drawn = nil
            skipped = false
            guard let picture else { return }
            var data: [String: String] = [:]
            let pictures = MarkdownOutline.relativePictures(text)
            var remaining = FileFormats.resourceTotalBytes
            var limited = pictures.skipped
            for url in pictures.urls {
                if Task.isCancelled { return }
                guard remaining > 0 else {
                    limited = true
                    break
                }
                if let got = await picture(url) {
                    let size = MarkdownOutline.pictureBytes(got)
                    guard size <= remaining else {
                        limited = true
                        break
                    }
                    remaining -= size
                    data[url] = got
                }
            }
            guard !Task.isCancelled else { return }
            let placed = MarkdownOutline.replacingPictures(text, with: data)
            skipped = limited || placed.skipped
            drawn = placed.source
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
                } else if let onLink {
                    onLink(link)
                } else {
                    return .discarded
                }
                return .handled
            })
    }
}

/// A file's rendered view by its kind (design/files.md §7), the same for a session file and an attachment. `onLink`
/// and `neighbor` are the document's folder: nil for an attachment, which has none, so nothing beside it is read.
struct FileRenderedContent: View {
    /// A document's pictures, read the way its page reads them.
    private static func pictures(_ read: @escaping @MainActor (String, RelatedFileKind) async -> String?)
        -> @MainActor (String) async -> String?
    {
        { url in await read(url, .picture) }
    }

    let text: String
    let kind: FileKind
    var anchor: String?
    var onLink: ((String) -> Void)?
    var neighbor: (@MainActor (String, RelatedFileKind) async -> String?)?
    let onShowSource: () -> Void

    var body: some View {
        switch kind.view {
        case .markdown:
            FileDocumentView(
                text: text, anchor: anchor, onLink: onLink,
                picture: neighbor.map(Self.pictures))
        case .csv, .tsv:
            FileTableView(table: FileFormats.table(text, separator: kind.view == .csv ? "," : "\t"))
        case .json:
            if let value = FileFormats.json(text) {
                FileJSONView(value: value)
            } else {
                VStack(alignment: .leading, spacing: CoveTheme.Space.s1) {
                    Text("This file isn’t valid JSON.").font(CoveTheme.Typography.footnote)
                        .foregroundStyle(CoveTheme.Colors.text2)
                    Button("Show Source", action: onShowSource).frame(minHeight: CoveTheme.Size.hit)
                }
                .padding(CoveTheme.Space.s2)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        case .html:
            FileHTMLView(html: text, neighbor: neighbor, onShowSource: onShowSource)
        case .mermaid:
            ScrollView {
                FileDiagramView(source: text, onSource: onShowSource).padding(CoveTheme.Space.s2)
            }
        case .svg:
            SafePageView(html: SafePageView.picture(svg: text))
        default:
            FileSourceView(text: text, language: kind.language)
        }
    }
}

private struct ResourceLimitNote: View {
    var body: some View {
        Text("Some pictures or styles beside it were too many or too large to show here.")
            .font(CoveTheme.Typography.footnote)
            .foregroundStyle(CoveTheme.Colors.text2)
            .padding(.horizontal, CoveTheme.Space.s2)
    }
}

/// An HTML file as a static page in the isolated renderer; one line says when something was left out.
struct FileHTMLView: View {
    let html: String
    let neighbor: (@MainActor (String, RelatedFileKind) async -> String?)?
    let onShowSource: () -> Void
    @State private var result: FileRendered?

    var body: some View {
        VStack(spacing: 0) {
            if case .page(_, true) = result { ResourceLimitNote() }
            if case .page(true, _) = result {
                Text("This preview doesn’t run scripts or load anything from the network.")
                    .font(CoveTheme.Typography.footnote)
                    .foregroundStyle(CoveTheme.Colors.text2)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, CoveTheme.Space.s2)
                    .padding(.vertical, CoveTheme.Space.s1)
            }
            if result == .failed {
                Text("Couldn’t show this page.").font(CoveTheme.Typography.footnote)
                Button("Show Source", action: onShowSource).frame(minHeight: CoveTheme.Size.hit)
            } else {
                FileRenderView(rendering: .page(html), neighbor: neighbor) { result = $0 }
            }
        }
        .onChange(of: html) { result = nil }
    }
}

/// Read-only source with line numbers, colored line by line in its language (an attachment's text).
struct FileSourceView: View {
    let text: String
    let language: String?

    var body: some View {
        let lines = text.split(omittingEmptySubsequences: false, whereSeparator: \.isNewline).map(String.init)
        ScrollView {
            LazyVStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
                ForEach(lines.indices, id: \.self) { index in
                    HStack(alignment: .firstTextBaseline, spacing: CoveTheme.Space.s1) {
                        Text(verbatim: String(index + 1))
                            .foregroundStyle(CoveTheme.Colors.text3)
                            .frame(minWidth: CoveTheme.Size.hit, alignment: .trailing)
                        SyntaxText(code: lines[index], language: language, streaming: false)
                            .foregroundStyle(CoveTheme.Colors.text)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
            }
            .font(CoveTheme.Typography.code)
            .textSelection(.enabled)
            .padding(.trailing, CoveTheme.Space.s2)
            .padding(.vertical, CoveTheme.Space.s1)
        }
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
        private var requested: String?

        /// Loads only once the blocking rule is in place, so the page never gets a moment to reach out.
        func load(_ html: String, into view: WKWebView) {
            guard requested != html else { return }
            requested = html
            guard loaded != html else { return }
            WKContentRuleListStore.default().compileContentRuleList(
                forIdentifier: "cove.file-page", encodedContentRuleList: SafePageView.rules
            ) { [weak self, weak view] list, _ in
                MainActor.assumeIsolated {
                    guard let self, let view, self.requested == html else { return }
                    guard let list else {
                        self.requested = nil
                        return
                    }
                    view.configuration.userContentController.removeAllContentRuleLists()
                    view.configuration.userContentController.add(list)
                    if view.loadHTMLString(html, baseURL: nil) != nil {
                        self.loaded = html
                    } else {
                        self.requested = nil
                    }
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
