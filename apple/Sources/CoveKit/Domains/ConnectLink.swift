import Foundation

/// Outcome of parsing a `cove://connect?...` QR / paste link (`backend/src/ops/link.ts`).
public enum ConnectLinkParseResult: Hashable, Sendable {
    /// A valid link for this client version carrying hub identity, addresses, and pinned SPKI fingerprint.
    case valid(ConnectTarget)
    /// Created by a newer hub version (`v > ConnectLink.currentVersion`); the app needs an update.
    case newer
    /// Not a Cove connect link, or malformed / incomplete parameters.
    case invalid
}

/// Formatter and parser for Cove connect links (`docs/architecture/api.md` §2, `backend/src/ops/link.ts`).
///
/// Format: `cove://connect?v=1&hub=<hub_id>&fp=<base64>&addr=<host:port>&addr=...&code=<pairing code>`
/// The code is one-time; the link never carries a long-lived credential. Unknown query parameters are
/// ignored for forward compatibility.
public enum ConnectLink {
    public static let prefix = "cove://connect?"
    public static let currentVersion = 1

    /// Parses a `cove://connect?...` string matching `backend/src/ops/link.ts`.
    public static func parse(_ raw: String) -> ConnectLinkParseResult {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.count >= prefix.count else { return .invalid }
        let head = String(trimmed.prefix(prefix.count)).lowercased()
        guard head == prefix else { return .invalid }

        let queryPart = String(trimmed.dropFirst(prefix.count))
        let items = parseFormQuery(queryPart)

        guard let rawVersion = items.first(where: { $0.name == "v" })?.value,
            let version = parsePositiveInteger(rawVersion)
        else {
            return .invalid
        }
        if version > currentVersion {
            return .newer
        }

        guard let hubID = items.first(where: { $0.name == "hub" })?.value, !hubID.isEmpty else {
            return .invalid
        }
        guard let fpRaw = items.first(where: { $0.name == "fp" })?.value,
            Fingerprint(strictBase64: fpRaw) != nil
        else {
            return .invalid
        }

        let addrs = items.filter { $0.name == "addr" }.map(\.value)
        guard !addrs.isEmpty, addrs.allSatisfy({ !$0.isEmpty }) else {
            return .invalid
        }

        let code = items.first(where: { $0.name == "code" })?.value
        if let code, code.isEmpty {
            return .invalid
        }
        let lanFirst: Bool? = items.first(where: { $0.name == "lan_first" })?.value == "1" ? true : nil
        return .valid(ConnectTarget(hubID: hubID, addrs: addrs, lanFirst: lanFirst, fingerprint: fpRaw, code: code))
    }

    /// Formats a ``ConnectTarget`` into the canonical `cove://connect?v=1&...` URL string.
    public static func format(_ target: ConnectTarget) -> String {
        var pairs: [(String, String)] = [
            ("v", String(currentVersion)),
            ("hub", target.hubID),
            ("fp", target.fingerprint),
        ]
        for addr in target.addrs {
            pairs.append(("addr", addr))
        }
        if target.lanFirst == true { pairs.append(("lan_first", "1")) }
        if let code = target.code, !code.isEmpty {
            pairs.append(("code", code))
        }
        let encoded = pairs.map { "\(encodeFormComponent($0.0))=\(encodeFormComponent($0.1))" }
            .joined(separator: "&")
        return prefix + encoded
    }

    /// Parses a `URLSearchParams`-compatible query string (`+` maps to space, percent escapes decoded).
    private static func parseFormQuery(_ query: String) -> [(name: String, value: String)] {
        guard !query.isEmpty else { return [] }
        return query.split(separator: "&", omittingEmptySubsequences: true).map { pair in
            if let eq = pair.firstIndex(of: "=") {
                let rawName = String(pair[..<eq])
                let rawValue = String(pair[pair.index(after: eq)...])
                return (decodeFormComponent(rawName), decodeFormComponent(rawValue))
            }
            return (decodeFormComponent(String(pair)), "")
        }
    }

    private static func decodeFormComponent(_ text: String) -> String {
        let withSpaces = text.replacingOccurrences(of: "+", with: " ")
        return withSpaces.removingPercentEncoding ?? withSpaces
    }

    private static func encodeFormComponent(_ text: String) -> String {
        var out = ""
        for byte in text.utf8 {
            if isUnreserved(byte) {
                out.append(Character(UnicodeScalar(byte)))
            } else if byte == UInt8(ascii: " ") {
                out.append("+")
            } else {
                let hi = hexUpper[Int(byte >> 4)]
                let lo = hexUpper[Int(byte & 0x0F)]
                out.append("%")
                out.append(hi)
                out.append(lo)
            }
        }
        return out
    }

    private static func isUnreserved(_ byte: UInt8) -> Bool {
        let isUpper = byte >= UInt8(ascii: "A") && byte <= UInt8(ascii: "Z")
        let isLower = byte >= UInt8(ascii: "a") && byte <= UInt8(ascii: "z")
        let isDigit = byte >= UInt8(ascii: "0") && byte <= UInt8(ascii: "9")
        let isSpecial =
            byte == UInt8(ascii: "-") || byte == UInt8(ascii: "_")
            || byte == UInt8(ascii: ".") || byte == UInt8(ascii: "*")
        return isUpper || isLower || isDigit || isSpecial
    }

    private static func parsePositiveInteger(_ raw: String) -> Int? {
        guard !raw.isEmpty, raw.utf8.allSatisfy({ $0 >= UInt8(ascii: "0") && $0 <= UInt8(ascii: "9") }) else {
            return nil
        }
        guard let value = Int(raw), value >= 1 else { return nil }
        return value
    }

    private static let hexUpper: [Character] = Array("0123456789ABCDEF")
}
