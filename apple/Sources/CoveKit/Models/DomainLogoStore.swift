import Foundation

/// A domain's logo as kept on this device: the picture `Domain.logo` named when it was downloaded.
public struct DomainLogo: Hashable, Sendable {
    public let ref: String
    public let data: Data
}

/// The domains' logos on this device, one file each, so they also show while a hub is out of reach. Without a
/// directory (tests) nothing is kept.
actor DomainLogoStore {
    private let directory: URL?

    init(directory: URL?) {
        self.directory = directory
    }

    func load(domainID: String, ref: String) -> Data? {
        file(domainID, ref).flatMap { try? Data(contentsOf: $0) }
    }

    /// Replaces what was kept for the domain.
    func save(_ logo: DomainLogo, domainID: String) {
        clear(domainID: domainID)
        guard let file = file(domainID, logo.ref) else { return }
        try? FileManager.default.createDirectory(
            at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? logo.data.write(to: file, options: .atomic)
    }

    func clear(domainID: String) {
        guard let folder = folder(domainID) else { return }
        try? FileManager.default.removeItem(at: folder)
    }

    private func folder(_ domainID: String) -> URL? {
        directory?.appendingPathComponent(domainID, isDirectory: true)
    }

    private func file(_ domainID: String, _ ref: String) -> URL? {
        // The hub's refs are hexadecimal; anything else is not used as a file name.
        guard !ref.isEmpty, ref.allSatisfy(\.isHexDigit) else { return nil }
        return folder(domainID)?.appendingPathComponent(ref)
    }
}
