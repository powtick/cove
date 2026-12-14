import Foundation

/// Structured short-time bucket for session list row tails (`design/strings/format.js`).
public enum ShortTimeToken: Hashable, Sendable {
    case now
    case minutes(Int)
    case hours(Int)
    case days(Int)
    case date(Date)
}

/// Structured relative-time bucket for activity timestamps (`design/strings/format.js`).
public enum RelativeTimeToken: Hashable, Sendable {
    case justNow
    case minutes(Int)
    case sameDayClock(String)
    case yesterday
    case weekday(Date)
    case monthDay(Date)
}

/// Pure timestamp, run-timer, duration, and byte-size formatters matching `design/strings/format.js`.
///
/// Produces either locale-neutral tokens (for SwiftUI localization) or deterministic 24-hour / numeric strings.
public enum TimeFormatter {
    /// Parses an RFC 3339 timestamp string (with or without fractional seconds) without allocating formatters.
    public static func parseISO8601(_ iso: String) -> Date? {
        if let parsed = iso.utf8.withContiguousStorageIfAvailable({ parseISO8601UTF8($0) }) {
            return parsed
        }
        let fallback = Array(iso.utf8)
        return fallback.withUnsafeBufferPointer { parseISO8601UTF8($0) }
    }

    private static func parseISO8601UTF8(_ bytes: UnsafeBufferPointer<UInt8>) -> Date? {
        // Minimum valid form: YYYY-MM-DDTHH:MM:SSZ (20 bytes)
        guard bytes.count >= 20 else { return nil }
        guard
            let year = parseDigits(bytes, 0, 4),
            bytes[4] == 0x2D,  // '-'
            let month = parseDigits(bytes, 5, 2), (1...12).contains(month),
            bytes[7] == 0x2D,  // '-'
            let day = parseDigits(bytes, 8, 2), (1...daysInMonth(year: year, month: month)).contains(day),
            bytes[10] == 0x54 || bytes[10] == 0x74 || bytes[10] == 0x20,  // 'T' | 't' | ' '
            let hour = parseDigits(bytes, 11, 2), (0...23).contains(hour),
            bytes[13] == 0x3A,  // ':'
            let minute = parseDigits(bytes, 14, 2), (0...59).contains(minute),
            bytes[16] == 0x3A,  // ':'
            let second = parseDigits(bytes, 17, 2), (0...60).contains(second)
        else {
            return nil
        }

        var idx = 19
        var fractionalSeconds = 0.0
        if idx < bytes.count && bytes[idx] == 0x2E {  // '.'
            idx += 1
            let fracStart = idx
            var scale = 0.1
            while idx < bytes.count, bytes[idx] >= 0x30, bytes[idx] <= 0x39 {
                if scale >= 1e-9 {
                    fractionalSeconds += Double(bytes[idx] - 0x30) * scale
                    scale *= 0.1
                }
                idx += 1
            }
            guard idx > fracStart else { return nil }
        }

        guard idx < bytes.count else { return nil }
        let tzOffsetSeconds: Int
        if bytes[idx] == 0x5A || bytes[idx] == 0x7A {  // 'Z' | 'z'
            guard idx + 1 == bytes.count else { return nil }
            tzOffsetSeconds = 0
        } else if bytes[idx] == 0x2B || bytes[idx] == 0x2D {  // '+' | '-'
            let sign = bytes[idx] == 0x2B ? 1 : -1
            if idx + 6 == bytes.count,
                let tzHour = parseDigits(bytes, idx + 1, 2), (0...23).contains(tzHour),
                bytes[idx + 3] == 0x3A,  // ':'
                let tzMin = parseDigits(bytes, idx + 4, 2), (0...59).contains(tzMin)
            {
                tzOffsetSeconds = sign * (tzHour * 3600 + tzMin * 60)
            } else if idx + 5 == bytes.count,
                let tzHour = parseDigits(bytes, idx + 1, 2), (0...23).contains(tzHour),
                let tzMin = parseDigits(bytes, idx + 3, 2), (0...59).contains(tzMin)
            {
                tzOffsetSeconds = sign * (tzHour * 3600 + tzMin * 60)
            } else {
                return nil
            }
        } else {
            return nil
        }

        let days = daysFromCivil(year: year, month: month, day: day)
        let wholeSeconds = days * 86_400 + hour * 3600 + minute * 60 + second - tzOffsetSeconds
        return Date(timeIntervalSince1970: Double(wholeSeconds) + fractionalSeconds)
    }

    private static func parseDigits(_ bytes: UnsafeBufferPointer<UInt8>, _ start: Int, _ count: Int) -> Int? {
        guard start + count <= bytes.count else { return nil }
        var value = 0
        for i in start..<(start + count) {
            let b = bytes[i]
            guard b >= 0x30 && b <= 0x39 else { return nil }
            value = value * 10 + Int(b - 0x30)
        }
        return value
    }

    private static func isLeapYear(_ year: Int) -> Bool {
        (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0)
    }

    private static func daysInMonth(year: Int, month: Int) -> Int {
        switch month {
        case 1, 3, 5, 7, 8, 10, 12: return 31
        case 4, 6, 9, 11: return 30
        case 2: return isLeapYear(year) ? 29 : 28
        default: return 0
        }
    }

    /// Howard Hinnant's civil-to-days algorithm (days since 1970-01-01 UTC).
    private static func daysFromCivil(year: Int, month: Int, day: Int) -> Int {
        let y = month <= 2 ? year - 1 : year
        let era = (y >= 0 ? y : y - 399) / 400
        let yoe = y - era * 400
        let mAdj = month > 2 ? month - 3 : month + 9
        let doy = (153 * mAdj + 2) / 5 + day - 1
        let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy
        return era * 146_097 + doe - 719_468
    }

    /// Formats a wall-clock 24-hour time (`"10:02"`) in the given time zone.
    public static func clockTime(iso: String, timeZone: TimeZone = .current) -> String {
        guard let date = parseISO8601(iso) else { return "" }
        return clockTime(date: date, timeZone: timeZone)
    }

    public static func clockTime(date: Date, timeZone: TimeZone = .current) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let comps = calendar.dateComponents([.hour, .minute], from: date)
        let hour = comps.hour ?? 0
        let minute = comps.minute ?? 0
        return String(format: "%02d:%02d", hour, minute)
    }

    /// Formats a running turn elapsed timer: `"0:43"`, `"12:05"`, `"1:02:16"`.
    public static func runTimer(sinceISO: String, now: Date) -> String {
        guard let start = parseISO8601(sinceISO) else { return "0:00" }
        return runTimer(seconds: max(0, Int(now.timeIntervalSince(start))))
    }

    public static func runTimer(seconds: Int) -> String {
        let clamped = max(0, seconds)
        let hours = clamped / 3600
        let minutes = (clamped % 3600) / 60
        let secs = clamped % 60
        if hours > 0 {
            return String(format: "%d:%02d:%02d", hours, minutes, secs)
        }
        return String(format: "%d:%02d", minutes, secs)
    }

    /// Classifies an ISO timestamp into a short-time token (`now`, `Nm`, `Nh`, `Nd`, or calendar date).
    public static func shortTimeToken(iso: String, now: Date) -> ShortTimeToken {
        guard let date = parseISO8601(iso) else { return .now }
        return shortTimeToken(date: date, now: now)
    }

    public static func shortTimeToken(date: Date, now: Date) -> ShortTimeToken {
        let secs = max(0, Int(now.timeIntervalSince(date)))
        if secs < 60 { return .now }
        if secs < 3600 { return .minutes(secs / 60) }
        if secs < 86_400 { return .hours(secs / 3600) }
        let days = secs / 86_400
        if days < 7 { return .days(days) }
        return .date(date)
    }

    /// Classifies an ISO timestamp into a relative-time token (`just now`, `N min`, `HH:mm`, `yesterday`, weekday, date).
    public static func relativeTimeToken(
        iso: String,
        now: Date,
        timeZone: TimeZone = .current
    ) -> RelativeTimeToken {
        guard let date = parseISO8601(iso) else { return .justNow }
        return relativeTimeToken(date: date, now: now, timeZone: timeZone)
    }

    public static func relativeTimeToken(
        date: Date,
        now: Date,
        timeZone: TimeZone = .current
    ) -> RelativeTimeToken {
        let secs = max(0, Int(now.timeIntervalSince(date)))
        if secs < 60 { return .justNow }
        if secs < 3600 { return .minutes(secs / 60) }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let startNow = calendar.startOfDay(for: now)
        let startThen = calendar.startOfDay(for: date)
        let days = calendar.dateComponents([.day], from: startThen, to: startNow).day ?? 0
        if days <= 0 {
            return .sameDayClock(clockTime(date: date, timeZone: timeZone))
        }
        if days == 1 {
            return .yesterday
        }
        if days < 7 {
            return .weekday(date)
        }
        return .monthDay(date)
    }

    /// Splits a duration in seconds into `(minutes, seconds)` for localized display.
    public static func durationComponents(seconds: Double) -> (minutes: Int, seconds: Int) {
        let total = max(0, Int(seconds.rounded()))
        return (total / 60, total % 60)
    }

    /// Formats a tool execution duration: sub-10s with 1 decimal (`"1.8"`), otherwise integer components.
    public static func toolDuration(ms: Int) -> ToolDurationToken {
        let clamped = max(0, ms)
        if clamped < 10_000 {
            let tenths = String(format: "%.1f", Double(clamped) / 1000.0)
            return .subTenSeconds(tenths)
        }
        let comps = durationComponents(seconds: Double(clamped) / 1000.0)
        return .minutesSeconds(minutes: comps.minutes, seconds: comps.seconds)
    }

    /// Splits uptime in seconds into `(days, hours, minutes)` for localized device status display.
    public static func uptimeComponents(seconds: Int) -> (days: Int, hours: Int, minutes: Int) {
        let clamped = max(0, seconds)
        let days = clamped / 86_400
        let hours = (clamped % 86_400) / 3600
        let minutes = (clamped % 3600) / 60
        return (days, hours, minutes)
    }

    /// Formats byte count cleanly: `"418 KB"`, `"2.3 MB"`, `"128 B"`.
    public static func fileSize(bytes: Int64) -> String {
        let units = ["B", "KB", "MB", "GB"]
        var value = Double(max(0, bytes))
        var unitIndex = 0
        while value >= 1024.0 && unitIndex < units.count - 1 {
            value /= 1024.0
            unitIndex += 1
        }
        if value < 10.0 && unitIndex > 0 {
            return String(format: "%.1f %@", value, units[unitIndex])
        }
        return "\(Int(value.rounded())) \(units[unitIndex])"
    }
}

/// Token for localized tool execution duration formatting.
public enum ToolDurationToken: Hashable, Sendable {
    case subTenSeconds(String)
    case minutesSeconds(minutes: Int, seconds: Int)
}
