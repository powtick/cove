import Foundation

/// An RFC 3339 timestamp, as ABP writes them: UTC, ending in `Z`, with at most millisecond precision
/// (`2026-11-30T10:00:00.123Z`).
///
/// The text is kept as received, so a timestamp is written back exactly as it came; ``date``
/// parses it, with or without a fraction and with any offset. A timestamp made from a `Date` is
/// written with milliseconds.
public struct Timestamp: RawRepresentable, Codable, Hashable, Sendable, CustomStringConvertible,
    ExpressibleByStringLiteral
{
    /// The timestamp as text.
    public var rawValue: String

    /// A timestamp with this text. It is not checked; ``date`` is `nil` when it does not parse.
    public init(rawValue: String) {
        self.rawValue = rawValue
    }

    public init(stringLiteral value: String) {
        self.rawValue = value
    }

    /// The timestamp of `date` in UTC, with milliseconds (rounded down).
    public init(_ date: Date) {
        self.init(milliseconds: Int64((date.timeIntervalSince1970 * 1000).rounded(.down)))
    }

    /// The timestamp of a count of milliseconds since 1970-01-01T00:00:00Z.
    public init(milliseconds: Int64) {
        var seconds = milliseconds / 1000
        var millis = milliseconds % 1000
        if millis < 0 {
            millis += 1000
            seconds -= 1
        }
        var days = seconds / 86_400
        var secondOfDay = seconds % 86_400
        if secondOfDay < 0 {
            secondOfDay += 86_400
            days -= 1
        }
        let (year, month, day) = Timestamp.civil(fromDays: days)
        func pad(_ value: Int64, _ width: Int) -> String {
            let text = String(value)
            return String(repeating: "0", count: max(0, width - text.count)) + text
        }
        rawValue =
            "\(pad(year, 4))-\(pad(month, 2))-\(pad(day, 2))T\(pad(secondOfDay / 3600, 2)):"
            + "\(pad(secondOfDay % 3600 / 60, 2)):\(pad(secondOfDay % 60, 2)).\(pad(millis, 3))Z"
    }

    public init(from decoder: any Decoder) throws {
        rawValue = try decoder.singleValueContainer().decode(String.self)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.singleValueContainer()
        try c.encode(rawValue)
    }

    public var description: String { rawValue }

    /// The point in time, or `nil` when the text is not an RFC 3339 date-time.
    public var date: Date? {
        guard let ms = milliseconds else { return nil }
        return Date(timeIntervalSince1970: Double(ms) / 1000)
    }

    /// Milliseconds since 1970-01-01T00:00:00Z (digits after the third of the fraction are
    /// dropped), or `nil` when the text is not an RFC 3339 date-time.
    public var milliseconds: Int64? {
        let bytes = Array(rawValue.utf8)
        var at = 0
        func digits(_ count: Int) -> Int64? {
            guard at + count <= bytes.count else { return nil }
            var value: Int64 = 0
            for byte in bytes[at..<at + count] {
                guard byte >= 48, byte <= 57 else { return nil }
                value = value * 10 + Int64(byte - 48)
            }
            at += count
            return value
        }
        func expect(_ chars: String) -> Bool {
            guard at < bytes.count, chars.utf8.contains(bytes[at]) else { return false }
            at += 1
            return true
        }
        guard let year = digits(4), expect("-"), let month = digits(2), expect("-"), let day = digits(2),
            expect("Tt "), let hour = digits(2), expect(":"), let minute = digits(2), expect(":"),
            let second = digits(2)
        else { return nil }
        var millis: Int64 = 0
        if at < bytes.count, bytes[at] == UInt8(ascii: ".") {
            at += 1
            var count = 0
            while at < bytes.count, bytes[at] >= 48, bytes[at] <= 57 {
                if count < 3 { millis = millis * 10 + Int64(bytes[at] - 48) }
                count += 1
                at += 1
            }
            guard count > 0 else { return nil }
            if count < 3 { millis *= Int64(pow(10, Double(3 - count))) }
        }
        var offset: Int64 = 0
        if expect("Zz") {
            offset = 0
        } else if at < bytes.count, bytes[at] == UInt8(ascii: "+") || bytes[at] == UInt8(ascii: "-") {
            let sign: Int64 = bytes[at] == UInt8(ascii: "-") ? -1 : 1
            at += 1
            guard let h = digits(2), expect(":"), let m = digits(2), h < 24, m < 60 else { return nil }
            offset = sign * (h * 60 + m) * 60
        } else {
            return nil
        }
        guard at == bytes.count, (1...12).contains(month), (1...Timestamp.daysIn(month, of: year)).contains(day),
            hour < 24, minute < 60, second <= 60
        else { return nil }
        let days = Timestamp.days(fromCivil: year, month, day)
        return ((days * 86_400 + hour * 3600 + minute * 60 + second) - offset) * 1000 + millis
    }

    private static func daysIn(_ month: Int64, of year: Int64) -> Int64 {
        switch month {
        case 2: return year % 4 == 0 && (year % 100 != 0 || year % 400 == 0) ? 29 : 28
        case 4, 6, 9, 11: return 30
        default: return 31
        }
    }

    /// Days since 1970-01-01 of a proleptic Gregorian date.
    private static func days(fromCivil year: Int64, _ month: Int64, _ day: Int64) -> Int64 {
        let y = month <= 2 ? year - 1 : year
        let era = (y >= 0 ? y : y - 399) / 400
        let yoe = y - era * 400
        let mp = (month + 9) % 12
        let doy = (153 * mp + 2) / 5 + day - 1
        let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy
        return era * 146_097 + doe - 719_468
    }

    /// The proleptic Gregorian date of a count of days since 1970-01-01.
    private static func civil(fromDays days: Int64) -> (Int64, Int64, Int64) {
        let z = days + 719_468
        let era = (z >= 0 ? z : z - 146_096) / 146_097
        let doe = z - era * 146_097
        let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365
        let doy = doe - (365 * yoe + yoe / 4 - yoe / 100)
        let mp = (5 * doy + 2) / 153
        let day = doy - (153 * mp + 2) / 5 + 1
        let month = mp < 10 ? mp + 3 : mp - 9
        return (yoe + era * 400 + (month <= 2 ? 1 : 0), month, day)
    }
}

extension Timestamp: Comparable {
    /// Orders by time when both parse, else by text.
    public static func < (a: Timestamp, b: Timestamp) -> Bool {
        if let x = a.milliseconds, let y = b.milliseconds, x != y { return x < y }
        return a.rawValue < b.rawValue
    }
}
