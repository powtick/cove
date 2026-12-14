import Foundation

/// RFC 9562 UUIDv7 generator for idempotent `request_id`, `input_id`, and `idempotency_key` values.
public enum UUIDv7 {
    /// Generates a lowercase hyphenated UUIDv7 string using the current Unix epoch millisecond timestamp.
    public static func generate(
        millisecondsSince1970: UInt64? = nil,
        randomBytes: (() -> [UInt8])? = nil
    ) -> String {
        let timestampMs = millisecondsSince1970 ?? UInt64(Date().timeIntervalSince1970 * 1000.0)
        var bytes = (randomBytes ?? defaultRandomBytes)()
        if bytes.count < 16 {
            bytes.append(contentsOf: repeatElement(0, count: 16 - bytes.count))
        }

        // 48-bit big-endian Unix timestamp in milliseconds.
        bytes[0] = UInt8((timestampMs >> 40) & 0xFF)
        bytes[1] = UInt8((timestampMs >> 32) & 0xFF)
        bytes[2] = UInt8((timestampMs >> 24) & 0xFF)
        bytes[3] = UInt8((timestampMs >> 16) & 0xFF)
        bytes[4] = UInt8((timestampMs >> 8) & 0xFF)
        bytes[5] = UInt8(timestampMs & 0xFF)

        // Version 7 (0111) in top 4 bits of byte 6.
        bytes[6] = (bytes[6] & 0x0F) | 0x70
        // RFC 4122 variant (10xx) in top 2 bits of byte 8.
        bytes[8] = (bytes[8] & 0x3F) | 0x80

        return formatHex(bytes)
    }

    private static func defaultRandomBytes() -> [UInt8] {
        var generator = SystemRandomNumberGenerator()
        var out: [UInt8] = []
        out.reserveCapacity(16)
        for _ in 0..<2 {
            let value = generator.next()
            for shift in stride(from: 56, through: 0, by: -8) {
                out.append(UInt8((value >> shift) & 0xFF))
            }
        }
        return out
    }

    private static func formatHex(_ bytes: [UInt8]) -> String {
        let hexDigits: [Character] = Array("0123456789abcdef")
        var result = ""
        result.reserveCapacity(36)
        for index in 0..<16 {
            if index == 4 || index == 6 || index == 8 || index == 10 {
                result.append("-")
            }
            let byte = Int(bytes[index])
            result.append(hexDigits[byte >> 4])
            result.append(hexDigits[byte & 0x0F])
        }
        return result
    }
}
