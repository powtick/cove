import Foundation

/// Quick Look needs a file URL. Keep each preview in its own directory for exactly the duration of the sheet.
public final class AttachmentPreviewFile: Sendable {
    public let url: URL

    @concurrent public static func make(_ data: Data, name: String) async throws -> AttachmentPreviewFile {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(
            UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false)
        let rawLeaf =
            name.split(omittingEmptySubsequences: false, whereSeparator: { $0 == "/" || $0 == "\\" })
            .last.map(String.init) ?? ""
        let safeName = (rawLeaf as NSString).lastPathComponent
        let leaf = ["", ".", "..", "/", "\\"].contains(safeName) ? "attachment" : safeName
        let preview = AttachmentPreviewFile(url: directory.appendingPathComponent(leaf, isDirectory: false))
        try data.write(to: preview.url, options: .atomic)
        return preview
    }

    private init(url: URL) { self.url = url }

    deinit { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
}
