import CoveKit
import SwiftUI
import WebKit

/// What the isolated renderer draws (design/files.md §7).
enum FileRendering: Equatable {
    /// Interactive HTML. The renderer reads local pictures, styles and scripts through `neighbor`.
    case page(String)
    /// A Mermaid diagram.
    case diagram(String, dark: Bool)

    var policy: FilePreviewPolicy {
        switch self {
        case .page: .page
        case .diagram: .diagram
        }
    }
}

/// What came back from drawing.
enum FileRendered: Equatable {
    case page(skipped: Bool)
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

/// Only the HTML child frame runs page scripts and loads remote resources. The renderer and its
/// neighbor handler live in a separate script world. Diagrams run only bundled code, offline.
struct FileRenderView: UIViewRepresentable {
    let rendering: FileRendering
    /// A file beside the page, by its relative URL: a script or style as text, or a picture as data; nil without a folder.
    var neighbor: (@MainActor (String, RelatedFileKind) async -> String?)?
    let onRendered: @MainActor (FileRendered) -> Void

    private static let world = WKContentWorld.world(name: FilePreviewPolicy.rendererWorld)

    /// Blocks every load but `data:`.
    static let rules = """
        [{"trigger":{"url-filter":".*"},"action":{"type":"block"}},
         {"trigger":{"url-filter":"^data:"},"action":{"type":"ignore-previous-rules"}}]
        """

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        let interactive = rendering.policy.allowsPageScripts
        configuration.defaultWebpagePreferences.allowsContentJavaScript = interactive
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
        if interactive {
            scripts.addScriptMessageHandler(context.coordinator, contentWorld: Self.world, name: "neighbor")
        }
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
        private var loadingShell = false

        func invalidate() {
            generation += 1
            drawn = nil
            navigation = nil
            loadingShell = false
        }

        private func loadShell(_ rendering: FileRendering, in view: WKWebView) {
            loadingShell = true
            navigation = view.loadHTMLString(Self.shell(for: rendering), baseURL: nil)
            if navigation == nil {
                DispatchQueue.main.async { [weak self, request = generation] in
                    guard let self, generation == request else { return }
                    onRendered(.failed)
                }
            }
        }

        func draw(_ rendering: FileRendering, in view: WKWebView) {
            guard drawn != rendering else { return }
            invalidate()
            let request = generation
            drawn = rendering
            view.stopLoading()
            view.isHidden = true
            if case .page = rendering {
                loadShell(rendering, in: view)
                return
            }
            WKContentRuleListStore.default().compileContentRuleList(
                forIdentifier: "cove.file-page", encodedContentRuleList: FileRenderView.rules
            ) { [weak self, weak view] list, _ in
                MainActor.assumeIsolated {
                    guard let self, let view, self.generation == request else { return }
                    guard let list else { return self.onRendered(.failed) }
                    view.configuration.userContentController.removeAllContentRuleLists()
                    view.configuration.userContentController.add(list)
                    self.loadShell(rendering, in: view)
                }
            }
        }

        private static func shell(for rendering: FileRendering) -> String {
            let policy = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:"
            switch rendering {
            case .page:
                return """
                    <!doctype html><meta name="viewport" content="width=device-width"><style>html,body,iframe{margin:0;width:100%;\
                    height:100%;border:0;display:block;background:transparent}</style>\
                    <iframe id="page" sandbox="allow-scripts" referrerpolicy="no-referrer"></iframe>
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
                onRendered(.page(skipped: values["skipped"] as? Bool ?? false))
            case .diagram:
                onRendered(.diagram(height: min(max(values["height"] as? CGFloat ?? 0, 16), 20_000)))
            }
        }

        /// The renderer asking for a file beside the page: answered only with what `neighbor` reads.
        func userContentController(
            _ controller: WKUserContentController, didReceive message: WKScriptMessage
        ) async -> (Any?, String?) {
            guard let body = message.body as? [String: Any], let url = body["url"] as? String,
                let kind = drawn?.policy.neighborKind(
                    world: message.world.name, mainFrame: message.frameInfo.isMainFrame,
                    url: url, kind: body["as"] as? String),
                let neighbor
            else { return (nil, nil) }
            return (await neighbor(url, kind), nil)
        }

        func webView(
            _ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
            decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void
        ) {
            guard
                drawn?.policy.allowsNavigation(
                    url: action.request.url?.absoluteString, other: action.navigationType == .other,
                    sourceMain: action.sourceFrame.isMainFrame, targetMain: action.targetFrame?.isMainFrame,
                    loadingShell: loadingShell) == true
            else { return decisionHandler(.cancel) }
            if action.targetFrame?.isMainFrame == true { loadingShell = false }
            decisionHandler(.allow)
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
                    Button("Show Source", action: onSource)
                        .buttonStyle(.coveTintedWords)
                        .frame(minHeight: CoveTheme.Size.hit)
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
