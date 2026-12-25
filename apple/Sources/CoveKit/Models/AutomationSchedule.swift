import Foundation

/// The five fields of a cron rule; nil when one doesn't parse. The hub computes the times (`task/preview`): this only
/// says whether a rule can be asked about and whether a simpler one says the same.
struct CronFields: Equatable {
    let minutes: [Int]
    let hours: [Int]
    /// Nil: `*`.
    let days: [Int]?
    let months: [Int]?
    let weekdays: [Int]?

    init?(_ expression: String) {
        let fields = expression.split(whereSeparator: \.isWhitespace).map(String.init)
        guard fields.count == 5,
            let minutes = Self.values(fields[0], in: 0...59), let hours = Self.values(fields[1], in: 0...23),
            let days = Self.values(fields[2], in: 1...31), let months = Self.values(fields[3], in: 1...12),
            let weekdays = Self.values(fields[4], in: 0...7)
        else { return nil }
        self.minutes = minutes
        self.hours = hours
        self.days = fields[2] == "*" ? nil : days
        self.months = fields[3] == "*" ? nil : months
        self.weekdays = fields[4] == "*" ? nil : Set(weekdays.map { $0 % 7 }).sorted()
    }

    /// `*`, numbers, ranges `a-b`, lists `a,b`, and steps on any of them (`*/15`, `9-17/2`).
    private static func values(_ field: String, in range: ClosedRange<Int>) -> [Int]? {
        var found: Set<Int> = []
        for part in field.split(separator: ",", omittingEmptySubsequences: false) {
            guard let match = part.wholeMatch(of: /(?:\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?/) else { return nil }
            let first = match.1.flatMap { Int($0) } ?? range.lowerBound
            let step = match.3.flatMap { Int($0) }
            let open = match.1 == nil || (match.2 == nil && step != nil)
            let last = open ? range.upperBound : match.2.flatMap { Int($0) } ?? first
            guard first <= last, range.contains(first), range.contains(last), step != 0 else { return nil }
            found.formUnion(stride(from: first, through: last, by: step ?? 1))
        }
        return found.sorted()
    }

    /// The simpler rule that means exactly this.
    var simpler: Rule? {
        guard days == nil, months == nil else { return nil }
        if hours.count == 1, minutes.count == 1 {
            let time = ClockTime(hour: hours[0], minute: minutes[0]).text
            guard let weekdays, weekdays.count < 7 else { return .daily(time: time) }
            return weekdays == [1, 2, 3, 4, 5] ? .weekdays(time: time) : .weekly(.init(days: weekdays, time: time))
        }
        guard weekdays == nil else { return nil }
        let hourly = minutes == [0]
        guard hourly || hours.count == 24 else { return nil }
        let values = hourly ? hours : minutes
        let whole = hourly ? 24 : 60
        guard whole.isMultiple(of: values.count) else { return nil }
        let step = whole / values.count
        guard values == Array(stride(from: 0, to: whole, by: step)) else { return nil }
        return .every(minutes: hourly ? step * 60 : step)
    }
}

/// `HH:MM` as a rule writes it.
public struct ClockTime: Hashable, Sendable {
    public var hour: Int
    public var minute: Int

    public init(hour: Int, minute: Int) {
        self.hour = hour
        self.minute = minute
    }

    public init?(_ text: String) {
        let parts = text.split(separator: ":").map { Int($0) }
        guard parts.count == 2, let hour = parts[0], let minute = parts[1], (0..<24).contains(hour),
            (0..<60).contains(minute)
        else { return nil }
        self.init(hour: hour, minute: minute)
    }

    public var text: String { Self.pad(hour) + ":" + Self.pad(minute) }

    static func pad(_ number: Int) -> String { number < 10 ? "0\(number)" : "\(number)" }
}

extension Rule {
    /// The kinds the form offers, in its order.
    public enum Kind: String, CaseIterable, Identifiable, Sendable {
        case daily, weekdays, weekly, every, once, cron
        public var id: Self { self }
    }

    /// The minute and hour steps the form offers: they divide the hour and the day evenly.
    public static let intervals = [5, 10, 15, 20, 30, 60, 120, 180, 240, 360, 480, 720]

    public var formKind: Kind { Kind(rawValue: kind) ?? .cron }

    /// The clock time, for the kinds that have one.
    public var clockTime: ClockTime? {
        switch self {
        case .daily(let time), .weekdays(let time): ClockTime(time)
        case .weekly(let weekly): ClockTime(weekly.time)
        case .every, .once, .cron, .unknown: nil
        }
    }

    public func at(_ time: ClockTime) -> Rule {
        switch self {
        case .daily: .daily(time: time.text)
        case .weekdays: .weekdays(time: time.text)
        case .weekly(let weekly): .weekly(.init(days: weekly.days, time: time.text))
        case .every, .once, .cron, .unknown: self
        }
    }

    /// Another kind that keeps what it can (the clock time) from this one; a single time starts tomorrow.
    public func switched(to kind: Kind, now: Date, in zone: TimeZone) -> Rule {
        let time = clockTime ?? ClockTime(hour: 9, minute: 0)
        switch kind {
        case .daily: return .daily(time: time.text)
        case .weekdays: return .weekdays(time: time.text)
        case .weekly: return .weekly(.init(days: [1], time: time.text))
        case .every: return .every(minutes: 60)
        case .cron: return .cron(expr: "0 9 * * 1-5")
        case .once:
            let calendar = Calendar.gregorian(in: zone)
            let tomorrow = calendar.date(byAdding: .day, value: 1, to: now) ?? now
            let start = calendar.date(bySettingHour: time.hour, minute: time.minute, second: 0, of: tomorrow)
            return .once(at: LocalTime.text(start ?? tomorrow, in: zone))
        }
    }

    /// Whether the hub can be asked about it at all; whether its time ever comes is the hub's to say.
    public var isComplete: Bool {
        switch self {
        case .weekly(let weekly): !weekly.days.isEmpty
        case .cron(let expression): CronFields(expression) != nil
        case .daily, .weekdays, .every, .once: true
        case .unknown: false
        }
    }
}

/// `YYYY-MM-DDTHH:MM`, the local time of a one-time rule.
public enum LocalTime {
    public static func text(_ date: Date, in zone: TimeZone) -> String {
        let parts = Calendar.gregorian(in: zone).dateComponents([.year, .month, .day, .hour, .minute], from: date)
        let day = [parts.month, parts.day].map { ClockTime.pad($0 ?? 1) }.joined(separator: "-")
        return "\(parts.year ?? 0)-\(day)T" + ClockTime(hour: parts.hour ?? 0, minute: parts.minute ?? 0).text
    }

    public static func date(_ text: String, in zone: TimeZone) -> Date? {
        guard let match = text.wholeMatch(of: /(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/) else { return nil }
        let parts = DateComponents(
            year: Int(match.1), month: Int(match.2), day: Int(match.3), hour: Int(match.4), minute: Int(match.5))
        return Calendar.gregorian(in: zone).date(from: parts)
    }
}

extension Calendar {
    static func gregorian(in zone: TimeZone) -> Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        return calendar
    }
}

extension CoveTask {
    /// Its schedule; one without comes from a newer hub.
    public var schedule: TaskTrigger.Schedule? {
        triggers.lazy.compactMap { if case .schedule(let schedule) = $0 { schedule } else { nil } }.first
    }

    /// The run its row tells about: the latest that started; a skipped one only while there is no other.
    public var shownRun: TaskRun? {
        lastRun ?? recentRuns.first { $0.state != .queued }
    }
}
