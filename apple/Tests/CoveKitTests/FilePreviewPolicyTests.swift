import Testing

@testable import CoveKit

@Suite
struct FilePreviewPolicyTests {
    @Test func pageScriptsAreSeparateFromTheRenderer() {
        #expect(FilePreviewPolicy.page.allowsPageScripts)
        #expect(!FilePreviewPolicy.diagram.allowsPageScripts)
        #expect(!FilePreviewPolicy.rendererWorld.isEmpty)
    }

    @Test func onlyTheBundledMainFrameCanRequestNeighborsForAnHTMLPage() {
        func request(
            _ policy: FilePreviewPolicy = .page, world: String? = FilePreviewPolicy.rendererWorld,
            main: Bool = true, url: String = "app.js", kind: String? = "text"
        ) -> RelatedFileKind? {
            policy.neighborKind(world: world, mainFrame: main, url: url, kind: kind)
        }
        #expect(request() == .text)
        #expect(request(url: "icon.png", kind: "picture") == .picture)
        #expect(request(.diagram) == nil)
        #expect(request(world: nil) == nil)
        #expect(request(world: "other") == nil)
        #expect(request(main: false) == nil)
        #expect(request(url: "") == nil)
        #expect(request(url: String(repeating: "x", count: 4097)) == nil)
        #expect(request(kind: nil) == nil)
        #expect(request(kind: "script") == nil)
    }

    @Test func navigationIsLimitedToTheInitialShellAndItsHTMLChild() {
        func allows(
            _ url: String, policy: FilePreviewPolicy = .page, other: Bool = true, sourceMain: Bool = true,
            targetMain: Bool? = false, loading: Bool = false
        ) -> Bool {
            policy.allowsNavigation(
                url: url, other: other, sourceMain: sourceMain, targetMain: targetMain, loadingShell: loading)
        }
        for policy in [FilePreviewPolicy.page, .diagram] {
            #expect(allows("about:blank", policy: policy, targetMain: true, loading: true))
            #expect(!allows("about:blank", policy: policy, targetMain: true))
            #expect(!allows("about:srcdoc", policy: policy, targetMain: true, loading: true))
            #expect(!allows("https://example.org", policy: policy, targetMain: true, loading: true))
        }
        for url in ["about:blank", "about:srcdoc"] {
            #expect(allows(url))
            #expect(!allows(url, policy: .diagram))
            #expect(!allows(url, targetMain: nil))
            #expect(!allows(url, other: false))
            #expect(!allows(url, sourceMain: false))
        }
        for url in ["https://example.org/", "file:///tmp/report.html", "data:text/html,hi", "about:srcdoc#other"] {
            #expect(!allows(url))
        }
    }
}
