import CoveKit
import SwiftUI
import WebKit

/// What the isolated renderer draws (design/files.md §7).
enum FileRendering: Equatable {
    /// An HTML file made static, its pictures and styles from beside it through `neighbor`.
    case page(String)
    /// A Mermaid diagram.
    case diagram(String, dark: Bool)
}

/// What came back from drawing.
enum FileRendered: Equatable {
    case page(trimmed: Bool, skipped: Bool = false)
    case diagram(height: CGFloat)
    case failed
}

/// The renderer's own code, bundled (apple/App/FilePage, generated from the desktop's): never fetched, never the file's.
private enum FilePageScripts {
    static let page = load("page")
    static let mermaid = load("mermaid")

    private static func load(_ name: String) -> String? {
        guard let url = Bundle.main.url(forResource: name, withExtension: "js") else { return nil }
        return try? String(contentsOf: url, encoding: .utf8)
    }
}

/// An isolated web view for one HTML page or diagram. The page itself may run no script (`allowsContentJavaScript`
/// off) and load nothing but `data:` (a content rule); only the bundled renderer runs, in the app's own script world,
/// so a file's scripts never run and nothing it holds reaches the app, the network or storage. An HTML page is made
/// static by the same code as on the desktop and shown in a frame with no permissions; no navigation goes anywhere.
struct FileRenderView: UIViewRepresentable {
    let rendering: FileRendering
    /// A file beside the page, by its relative URL: a style sheet's text or a picture as data; nil without a folder.
    var neighbor: (@MainActor (String, RelatedFileKind) async -> String?)?
    let onRendered: @MainActor (FileRendered) -> Void

    private static let world = WKContentWorld.world(name: "cove-file-page")

    /// Blocks every load but `data:`.
    static let rules = """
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
        let scripts = configuration.userContentController
        if let page = FilePageScripts.page {
            scripts.addUserScript(
                WKUserScript(source: page, injectionTime: .atDocumentStart, forMainFrameOnly: true, in: Self.world))
        }
        if case .diagram = rendering, let mermaid = FilePageScripts.mermaid {
            scripts.addUserScript(
                WKUserScript(source: mermaid, injectionTime: .atDocumentStart, forMainFrameOnly: true, in: Self.world))
        }
        scripts.addScriptMessageHandler(context.coordinator, contentWorld: Self.world, name: "neighbor")
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.navigationDelegate = context.coordinator
        view.uiDelegate = context.coordinator
        view.allowsLinkPreview = false
        view.isOpaque = false
        view.backgroundColor = .clear
        view.scrollView.backgroundColor = .clear
        if case .diagram = rendering { view.scrollView.isScrollEnabled = false }
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {
        context.coordinator.neighbor = neighbor
        context.coordinator.onRendered = onRendered
        context.coordinator.draw(rendering, in: view)
    }

    static func dismantleUIView(_ view: WKWebView, coordinator: Coordinator) {
        coordinator.invalidate()
        view.stopLoading()
        view.configuration.userContentController.removeAllScriptMessageHandlers()
    }

    @MainActor final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandlerWithReply {
        var neighbor: (@MainActor (String, RelatedFileKind) async -> String?)?
        var onRendered: @MainActor (FileRendered) -> Void = { _ in }
        private var drawn: FileRendering?
        private var navigation: WKNavigation?
        private var generation = 0

        func invalidate() {
            generation += 1
            drawn = nil
            navigation = nil
        }

        /// The shell the renderer draws into, then the drawing once it has loaded with the blocking rule in place.
        func draw(_ rendering: FileRendering, in view: WKWebView) {
            guard drawn != rendering else { return }
            invalidate()
            let request = generation
            drawn = rendering
            view.stopLoading()
            view.isHidden = true
            WKContentRuleListStore.default().compileContentRuleList(
                forIdentifier: "cove.file-page", encodedContentRuleList: FileRenderView.rules
            ) { [weak self, weak view] list, _ in
                MainActor.assumeIsolated {
                    guard let self, let view, self.generation == request else { return }
                    guard let list else { return self.onRendered(.failed) }
                    view.configuration.userContentController.removeAllContentRuleLists()
                    view.configuration.userContentController.add(list)
                    self.navigation = view.loadHTMLString(Self.shell(for: rendering), baseURL: nil)
                    if self.navigation == nil { self.onRendered(.failed) }
                }
            }
        }

        private static func shell(for rendering: FileRendering) -> String {
            let policy = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:"
            switch rendering {
            case .page:
                return """
                    <!doctype html><meta http-equiv="Content-Security-Policy" content="\(policy)">\
                    <meta name="viewport" content="width=device-width"><style>html,body,iframe{margin:0;width:100%;\
                    height:100%;border:0;display:block;background:transparent}</style>\
                    <iframe id="page" sandbox="" referrerpolicy="no-referrer"></iframe>
                    """
            case .diagram(_, let dark):
                return """
                    <!doctype html><meta http-equiv="Content-Security-Policy" content="\(policy)">\
                    <meta name="viewport" content="width=device-width"><style>:root{color-scheme:\(dark ? "dark" : "light")}\
                    html,body{margin:0;background:transparent}#out svg{display:block;margin:0 auto;max-width:100%;\
                    height:auto}</style><div id="out"></div>
                    """
            }
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            guard let navigation, navigation === self.navigation, let rendering = drawn else { return }
            self.navigation = nil
            let request = generation
            Task { await run(rendering, in: webView, request: request) }
        }

        private func run(_ rendering: FileRendering, in view: WKWebView, request: Int) async {
            guard generation == request else { return }
            let result: Any?
            do {
                switch rendering {
                case .page(let html):
                    result = try await view.callAsyncJavaScript(
                        "return await covePage.page(html)", arguments: ["html": html], in: nil,
                        contentWorld: FileRenderView.world)
                case .diagram(let source, let dark):
                    result = try await view.callAsyncJavaScript(
                        "return await covePage.diagram(source, dark)", arguments: ["source": source, "dark": dark],
                        in: nil, contentWorld: FileRenderView.world)
                }
            } catch {
                if generation == request { onRendered(.failed) }
                return
            }
            guard generation == request else { return }
            guard let values = result as? [String: Any] else { return onRendered(.failed) }
            view.isHidden = false
            switch rendering {
            case .page:
                onRendered(
                    .page(trimmed: values["trimmed"] as? Bool ?? true, skipped: values["skipped"] as? Bool ?? false))
            case .diagram:
                onRendered(.diagram(height: min(max(values["height"] as? CGFloat ?? 0, 16), 20_000)))
            }
        }

        /// The renderer asking for a file beside the page: answered only with what `neighbor` reads.
        func userContentController(
            _ controller: WKUserContentController, didReceive message: WKScriptMessage
        ) async -> (Any?, String?) {
            guard let body = message.body as? [String: Any], let url = body["url"] as? String, url.count <= 4096,
                let neighbor
            else { return (nil, nil) }
            return (await neighbor(url, body["as"] as? String == "text" ? .text : .picture), nil)
        }

        func webView(
            _ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
            decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void
        ) {
            // The shell loads, and the page's frame takes its static document; nothing else navigates anywhere.
            let url = action.request.url?.absoluteString ?? ""
            let shell =
                action.targetFrame?.isMainFrame == true && action.navigationType == .other && url == "about:blank"
            let frame = action.targetFrame?.isMainFrame == false && (url == "about:srcdoc" || url == "about:blank")
            decisionHandler(shell || frame ? .allow : .cancel)
        }

        func webView(
            _ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
            for action: WKNavigationAction, windowFeatures: WKWindowFeatures
        ) -> WKWebView? { nil }
    }
}

/// A Mermaid diagram sized to its drawing; one that won't draw says so and offers its source.
struct FileDiagramView: View {
    let source: String
    var onSource: (() -> Void)?
    @Environment(\.colorScheme) private var scheme
    @State private var drawn: FileRendered?

    var body: some View {
        content.onChange(of: source) { drawn = nil }
    }

    @ViewBuilder private var content: some View {
        if drawn == .failed {
            VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
                Text("Couldn’t draw this diagram.")
                    .font(CoveTheme.Typography.footnote)
                    .foregroundStyle(CoveTheme.Colors.text2)
                if let onSource {
                    Button("Show Source", action: onSource).frame(minHeight: CoveTheme.Size.hit)
                } else {
                    Text(verbatim: source).font(CoveTheme.Typography.code).foregroundStyle(CoveTheme.Colors.text)
                        .textSelection(.enabled)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        } else {
            FileRenderView(rendering: .diagram(source, dark: scheme == .dark)) { drawn = $0 }
                .frame(
                    height: {
                        guard case .diagram(let height) = drawn else { return CoveTheme.Size.hit }
                        return height
                    }()
                )
                .accessibilityLabel(Text(verbatim: source))
        }
    }
}
