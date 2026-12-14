import Foundation

/// One dispatch order per race. A preferred address never delays the other candidates.
public enum HubAddress {
    public static let wrongHub = "wrong_hub"

    public static func ordered(_ addresses: [String], preferred: String? = nil) -> [String] {
        var seen = Set<String>()
        var candidates = addresses.map(normalizeAddress).filter { !$0.isEmpty && seen.insert($0).inserted }
        if let preferred, let index = candidates.firstIndex(of: preferred), index > 0 {
            candidates.insert(candidates.remove(at: index), at: 0)
        }
        return candidates
    }

    /// Builds a `wss://.../abp` URL from a hub address string (`host:port` or `https://host:port`).
    public static func webSocketURL(address: String, path: String = "/abp") -> URL? {
        guard let base = httpsURL(address: address, path: path),
            var components = URLComponents(url: base, resolvingAgainstBaseURL: false)
        else {
            return nil
        }
        components.scheme = "wss"
        return components.url
    }

    /// Normalizes a hub address string by trimming whitespace and trailing slashes.
    public static func normalizeAddress(_ raw: String) -> String {
        var trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        while trimmed.hasSuffix("/") {
            trimmed.removeLast()
        }
        return trimmed
    }

    /// Builds an `https://...<path>` URL from a hub address string (`host:port` or `https://host:port`).
    public static func httpsURL(address: String, path: String) -> URL? {
        let trimmed = Self.normalizeAddress(address)
        guard !trimmed.isEmpty else { return nil }

        let withScheme: String
        if trimmed.hasPrefix("https://") {
            withScheme = trimmed
        } else if trimmed.hasPrefix("wss://") {
            withScheme = "https://" + String(trimmed.dropFirst("wss://".count))
        } else if trimmed.contains("://") {
            // Reject insecure plaintext schemes (`http://`, `ws://`): hub only speaks TLS.
            return nil
        } else {
            withScheme = "https://\(trimmed)"
        }

        guard var components = URLComponents(string: withScheme),
            components.host != nil
        else {
            return nil
        }

        let normalizedPath = path.hasPrefix("/") ? path : "/\(path)"
        let existingPath = components.path == "/" ? "" : components.path
        components.path = existingPath + normalizedPath
        return components.url
    }
}
