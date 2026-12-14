import Foundation

#if canImport(CryptoKit)
    import CryptoKit
#endif

/// Canonical SHA-256 SubjectPublicKeyInfo (SPKI) fingerprint used to pin a hub's self-signed TLS certificate.
public struct Fingerprint: Hashable, Sendable, Codable, CustomStringConvertible {
    /// Raw 32-byte SHA-256 digest of the certificate's DER-encoded SubjectPublicKeyInfo.
    public let digest: Data

    /// Standard 44-character base64 wire representation (`^[A-Za-z0-9+/]{43}=$`), matching
    /// `Domain.fingerprint` and `ConnectTarget.fingerprint`.
    public var base64: String {
        digest.base64EncodedString()
    }

    /// `curl --pinnedpubkey` representation (`sha256//<base64>`).
    public var pinnedPublicKey: String {
        "sha256//\(base64)"
    }

    /// Lowercase hexadecimal representation (64 hex characters).
    public var hex: String {
        digest.map { byte in
            let high = Self.hexChars[Int(byte >> 4)]
            let low = Self.hexChars[Int(byte & 0x0F)]
            return "\(high)\(low)"
        }.joined()
    }

    public var description: String { base64 }

    /// Creates a fingerprint from a 32-byte SHA-256 digest.
    public init?(digest: Data) {
        guard digest.count == 32 else { return nil }
        self.digest = digest
    }

    /// Parses a strict canonical standard base64 fingerprint (`^[A-Za-z0-9+/]{43}=$`).
    public init?(strictBase64 raw: String) {
        let utf8 = Array(raw.utf8)
        guard utf8.count == 44, utf8[43] == UInt8(ascii: "=") else { return nil }
        for index in 0..<43 {
            let b = utf8[index]
            let isUpper = b >= UInt8(ascii: "A") && b <= UInt8(ascii: "Z")
            let isLower = b >= UInt8(ascii: "a") && b <= UInt8(ascii: "z")
            let isDigit = b >= UInt8(ascii: "0") && b <= UInt8(ascii: "9")
            let isSym = b == UInt8(ascii: "+") || b == UInt8(ascii: "/")
            guard isUpper || isLower || isDigit || isSym else { return nil }
        }
        guard let data = Data(base64Encoded: raw), data.count == 32 else { return nil }
        self.digest = data
    }

    /// Parses a fingerprint from standard base64, `sha256//<base64>`, `sha256:<hex>`, colon-separated hex, or 64-char hex.
    public init?(parsing raw: String) {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }

        if let strict = Fingerprint(strictBase64: trimmed) {
            self = strict
            return
        }

        if let b64 = Self.stripPrefix(trimmed, prefixes: ["sha256//", "SHA256//"]) {
            guard let data = Data(base64Encoded: b64), data.count == 32 else { return nil }
            self.digest = data
            return
        }

        let hexCandidate = Self.stripPrefix(trimmed, prefixes: ["sha256:", "SHA256:"]) ?? trimmed
        let cleaned = hexCandidate.replacingOccurrences(of: ":", with: "")
        if let data = Self.decodeHex(cleaned), data.count == 32 {
            self.digest = data
            return
        }

        if let data = Data(base64Encoded: trimmed), data.count == 32 {
            self.digest = data
            return
        }

        return nil
    }

    /// Computes the SPKI SHA-256 fingerprint from DER-encoded SubjectPublicKeyInfo bytes.
    public static func fromSPKI(_ spkiDER: Data) -> Fingerprint {
        let digest = sha256(spkiDER)
        return Fingerprint(rawValidatedDigest: digest)
    }

    /// Extracts the raw DER-encoded SubjectPublicKeyInfo bytes from an X.509 certificate DER blob.
    ///
    /// Works identically across RSA, ECDSA, and Ed25519 certificates without depending on key-type
    /// header tables, matching `curl --pinnedpubkey 'sha256//...'` byte for byte.
    public static func extractSPKI(fromCertificateDER certDER: Data) -> Data? {
        let bytes = [UInt8](certDER)
        // Certificate ::= SEQUENCE { tbsCertificate, signatureAlgorithm, signatureValue }
        guard let certSeq = readDERElement(bytes, at: 0), certSeq.tag == 0x30 else { return nil }
        // tbsCertificate ::= SEQUENCE { [0] version OPTIONAL, serialNumber, signature, issuer, validity, subject, spki }
        guard let tbsSeq = readDERElement(bytes, at: certSeq.valueStart), tbsSeq.tag == 0x30 else { return nil }

        var cursor = tbsSeq.valueStart
        let tbsEnd = tbsSeq.nextOffset

        // Optional explicit [0] version tag (0xA0)
        if cursor < tbsEnd, bytes[cursor] == 0xA0 {
            guard let version = readDERElement(bytes, at: cursor) else { return nil }
            cursor = version.nextOffset
        }

        // Skip 5 required fields: serialNumber, signature, issuer, validity, subject
        for _ in 0..<5 {
            guard cursor < tbsEnd, let field = readDERElement(bytes, at: cursor) else { return nil }
            cursor = field.nextOffset
        }

        // 6th field is SubjectPublicKeyInfo (SEQUENCE)
        guard cursor < tbsEnd,
            let spki = readDERElement(bytes, at: cursor),
            spki.tag == 0x30,
            spki.nextOffset <= tbsEnd
        else {
            return nil
        }

        return Data(bytes[cursor..<spki.nextOffset])
    }

    /// Computes the SPKI SHA-256 fingerprint directly from a DER-encoded X.509 certificate.
    public static func fromCertificateDER(_ certDER: Data) -> Fingerprint? {
        guard let spki = extractSPKI(fromCertificateDER: certDER) else { return nil }
        return fromSPKI(spki)
    }

    private struct DERElement {
        let tag: UInt8
        let valueStart: Int
        let nextOffset: Int
    }

    private static func readDERElement(_ bytes: [UInt8], at offset: Int) -> DERElement? {
        guard offset + 2 <= bytes.count else { return nil }
        let tag = bytes[offset]
        let firstLen = bytes[offset + 1]
        let length: Int
        let valueStart: Int

        if firstLen < 0x80 {
            length = Int(firstLen)
            valueStart = offset + 2
        } else {
            let count = Int(firstLen & 0x7F)
            guard count > 0, count <= 4, offset + 2 + count <= bytes.count else { return nil }
            var decoded = 0
            for i in 0..<count {
                decoded = (decoded << 8) | Int(bytes[offset + 2 + i])
            }
            length = decoded
            valueStart = offset + 2 + count
        }

        guard length >= 0, valueStart + length <= bytes.count else { return nil }
        return DERElement(tag: tag, valueStart: valueStart, nextOffset: valueStart + length)
    }

    /// Constant-time comparison against another fingerprint.
    public func matches(_ other: Fingerprint) -> Bool {
        guard digest.count == other.digest.count else { return false }
        var diff: UInt8 = 0
        for (a, b) in zip(digest, other.digest) {
            diff |= a ^ b
        }
        return diff == 0
    }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.singleValueContainer()
        let raw = try container.decode(String.self)
        guard let parsed = Fingerprint(parsing: raw) else {
            throw DecodingError.dataCorruptedError(
                in: container,
                debugDescription: "Invalid SPKI SHA-256 fingerprint"
            )
        }
        self = parsed
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(base64)
    }

    /// Wraps raw public key bytes with the ASN.1 SubjectPublicKeyInfo header for common TLS key algorithms.
    public enum PublicKeyAlgorithm: Hashable, Sendable {
        case rsa2048
        case rsa3072
        case rsa4096
        case ecP256
        case ecP384
        case ed25519
    }

    /// Builds a DER SubjectPublicKeyInfo structure from a key's raw external representation.
    public static func spkiDER(algorithm: PublicKeyAlgorithm, rawKeyBytes: Data) -> Data {
        switch algorithm {
        case .ecP256:
            return Data(Self.ecP256SPKIHeader) + rawKeyBytes
        case .ecP384:
            return Data(Self.ecP384SPKIHeader) + rawKeyBytes
        case .ed25519:
            return Data(Self.ed25519SPKIHeader) + rawKeyBytes
        case .rsa2048, .rsa3072, .rsa4096:
            return Self.wrapRSASPKI(pkcs1Bytes: rawKeyBytes)
        }
    }

    /// Computes a 32-byte SHA-256 digest across Apple and Linux platforms.
    public static func sha256(_ data: Data) -> Data {
        #if canImport(CryptoKit)
            return Data(SHA256.hash(data: data))
        #else
            return PureSHA256.hash(data)
        #endif
    }

    private init(rawValidatedDigest: Data) {
        self.digest = rawValidatedDigest
    }

    private static let hexChars: [Character] = Array("0123456789abcdef")

    // ASN.1 SPKI prefixes for uncompressed EC points and Ed25519 keys.
    private static let ecP256SPKIHeader: [UInt8] = [
        0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2A, 0x86,
        0x48, 0xCE, 0x3D, 0x02, 0x01, 0x06, 0x08, 0x2A,
        0x86, 0x48, 0xCE, 0x3D, 0x03, 0x01, 0x07, 0x03,
        0x42, 0x00,
    ]

    private static let ecP384SPKIHeader: [UInt8] = [
        0x30, 0x76, 0x30, 0x10, 0x06, 0x07, 0x2A, 0x86,
        0x48, 0xCE, 0x3D, 0x02, 0x01, 0x06, 0x05, 0x2B,
        0x81, 0x04, 0x00, 0x22, 0x03, 0x62, 0x00,
    ]

    private static let ed25519SPKIHeader: [UInt8] = [
        0x30, 0x2A, 0x30, 0x05, 0x06, 0x03, 0x2B, 0x65,
        0x70, 0x03, 0x21, 0x00,
    ]

    // AlgorithmIdentifier SEQUENCE for rsaEncryption (OID 1.2.840.113549.1.1.1) + NULL.
    private static let rsaAlgorithmID: [UInt8] = [
        0x30, 0x0D, 0x06, 0x09, 0x2A, 0x86, 0x48, 0x86,
        0xF7, 0x0D, 0x01, 0x01, 0x01, 0x05, 0x00,
    ]

    private static func wrapRSASPKI(pkcs1Bytes: Data) -> Data {
        var bitString = Data([0x03])
        bitString.append(contentsOf: derLength(pkcs1Bytes.count + 1))
        bitString.append(0x00)
        bitString.append(pkcs1Bytes)

        var inner = Data(rsaAlgorithmID)
        inner.append(bitString)

        var seq = Data([0x30])
        seq.append(contentsOf: derLength(inner.count))
        seq.append(inner)
        return seq
    }

    private static func derLength(_ length: Int) -> [UInt8] {
        if length < 0x80 {
            return [UInt8(length)]
        }
        var bytes: [UInt8] = []
        var value = length
        while value > 0 {
            bytes.insert(UInt8(value & 0xFF), at: 0)
            value >>= 8
        }
        return [0x80 | UInt8(bytes.count)] + bytes
    }

    private static func stripPrefix(_ string: String, prefixes: [String]) -> String? {
        for prefix in prefixes where string.hasPrefix(prefix) {
            return String(string.dropFirst(prefix.count))
        }
        return nil
    }

    private static func decodeHex(_ hex: String) -> Data? {
        let bytes = Array(hex.utf8)
        guard bytes.count.isMultiple(of: 2) else { return nil }
        var out = Data()
        out.reserveCapacity(bytes.count / 2)
        var index = 0
        while index < bytes.count {
            guard let hi = hexNibble(bytes[index]), let lo = hexNibble(bytes[index + 1]) else {
                return nil
            }
            out.append((hi << 4) | lo)
            index += 2
        }
        return out
    }

    private static func hexNibble(_ ascii: UInt8) -> UInt8? {
        switch ascii {
        case UInt8(ascii: "0")...UInt8(ascii: "9"):
            return ascii - UInt8(ascii: "0")
        case UInt8(ascii: "a")...UInt8(ascii: "f"):
            return ascii - UInt8(ascii: "a") + 10
        case UInt8(ascii: "A")...UInt8(ascii: "F"):
            return ascii - UInt8(ascii: "A") + 10
        default:
            return nil
        }
    }
}

/// Pure-Swift FIPS 180-4 SHA-256 implementation used on non-CryptoKit platforms (e.g. Linux CI).
enum PureSHA256 {
    private static let k: [UInt32] = [
        0x428A_2F98, 0x7137_4491, 0xB5C0_FBCF, 0xE9B5_DBA5, 0x3956_C25B, 0x59F1_11F1, 0x923F_82A4, 0xAB1C_5ED5,
        0xD807_AA98, 0x1283_5B01, 0x2431_85BE, 0x550C_7DC3, 0x72BE_5D74, 0x80DE_B1FE, 0x9BDC_06A7, 0xC19B_F174,
        0xE49B_69C1, 0xEFBE_4786, 0x0FC1_9DC6, 0x240C_A1CC, 0x2DE9_2C6F, 0x4A74_84AA, 0x5CB0_A9DC, 0x76F9_88DA,
        0x983E_5152, 0xA831_C66D, 0xB003_27C8, 0xBF59_7FC7, 0xC6E0_0BF3, 0xD5A7_9147, 0x06CA_6351, 0x1429_2967,
        0x27B7_0A85, 0x2E1B_2138, 0x4D2C_6DFC, 0x5338_0D13, 0x650A_7354, 0x766A_0ABB, 0x81C2_C92E, 0x9272_2C85,
        0xA2BF_E8A1, 0xA81A_664B, 0xC24B_8B70, 0xC76C_51A3, 0xD192_E819, 0xD699_0624, 0xF40E_3585, 0x106A_A070,
        0x19A4_C116, 0x1E37_6C08, 0x2748_774C, 0x34B0_BCB5, 0x391C_0CB3, 0x4ED8_AA4A, 0x5B9C_CA4F, 0x682E_6FF3,
        0x748F_82EE, 0x78A5_636F, 0x84C8_7814, 0x8CC7_0208, 0x90BE_FFFA, 0xA450_6CEB, 0xBEF9_A3F7, 0xC671_78F2,
    ]

    static func hash(_ data: Data) -> Data {
        var h: [UInt32] = [
            0x6A09_E667, 0xBB67_AE85, 0x3C6E_F372, 0xA54F_F53A,
            0x510E_527F, 0x9B05_688C, 0x1F83_D9AB, 0x5BE0_CD19,
        ]
        var bytes = [UInt8](data)
        let bitLength = UInt64(bytes.count) * 8
        bytes.append(0x80)
        while (bytes.count % 64) != 56 {
            bytes.append(0x00)
        }
        for shift in stride(from: 56, through: 0, by: -8) {
            bytes.append(UInt8((bitLength >> shift) & 0xFF))
        }

        var w = [UInt32](repeating: 0, count: 64)
        var offset = 0
        while offset < bytes.count {
            for i in 0..<16 {
                let base = offset + i * 4
                w[i] =
                    (UInt32(bytes[base]) << 24)
                    | (UInt32(bytes[base + 1]) << 16)
                    | (UInt32(bytes[base + 2]) << 8)
                    | UInt32(bytes[base + 3])
            }
            for i in 16..<64 {
                let s0 = rotateRight(w[i - 15], 7) ^ rotateRight(w[i - 15], 18) ^ (w[i - 15] >> 3)
                let s1 = rotateRight(w[i - 2], 17) ^ rotateRight(w[i - 2], 19) ^ (w[i - 2] >> 10)
                w[i] = w[i - 16] &+ s0 &+ w[i - 7] &+ s1
            }
            var a = h[0]
            var b = h[1]
            var c = h[2]
            var d = h[3]
            var e = h[4]
            var f = h[5]
            var g = h[6]
            var hh = h[7]
            for i in 0..<64 {
                let s1 = rotateRight(e, 6) ^ rotateRight(e, 11) ^ rotateRight(e, 25)
                let ch = (e & f) ^ ((~e) & g)
                let temp1 = hh &+ s1 &+ ch &+ k[i] &+ w[i]
                let s0 = rotateRight(a, 2) ^ rotateRight(a, 13) ^ rotateRight(a, 22)
                let maj = (a & b) ^ (a & c) ^ (b & c)
                let temp2 = s0 &+ maj
                hh = g
                g = f
                f = e
                e = d &+ temp1
                d = c
                c = b
                b = a
                a = temp1 &+ temp2
            }
            h[0] &+= a
            h[1] &+= b
            h[2] &+= c
            h[3] &+= d
            h[4] &+= e
            h[5] &+= f
            h[6] &+= g
            h[7] &+= hh
            offset += 64
        }

        var out = Data()
        out.reserveCapacity(32)
        for word in h {
            out.append(UInt8((word >> 24) & 0xFF))
            out.append(UInt8((word >> 16) & 0xFF))
            out.append(UInt8((word >> 8) & 0xFF))
            out.append(UInt8(word & 0xFF))
        }
        return out
    }

    private static func rotateRight(_ value: UInt32, _ bits: UInt32) -> UInt32 {
        (value >> bits) | (value << (32 - bits))
    }
}
