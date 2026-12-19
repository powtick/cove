/// Decisions shared by the WebKit delegates for a single isolated preview.
/// Only bundled scripts in the named world can ask the app for adjacent files.
public enum FilePreviewPolicy: Sendable {
    case page, diagram

    public static let rendererWorld = "cove-file-page"
    public var allowsPageScripts: Bool { self == .page }

    public func neighborKind(world: String?, mainFrame: Bool, url: String, kind: String?) -> RelatedFileKind? {
        guard self == .page, mainFrame, world == Self.rendererWorld, !url.isEmpty, url.count <= 4096 else { return nil }
        switch kind {
        case "text": return .text
        case "picture": return .picture
        default: return nil
        }
    }

    /// Only the initial shell and the HTML renderer’s child document may load.
    /// A missing target would create a new window.
    public func allowsNavigation(
        url: String?, other: Bool, sourceMain: Bool, targetMain: Bool?, loadingShell: Bool
    ) -> Bool {
        guard other, let targetMain else { return false }
        if targetMain { return loadingShell && url == "about:blank" }
        return self == .page && sourceMain && (url == "about:srcdoc" || url == "about:blank")
    }
}
