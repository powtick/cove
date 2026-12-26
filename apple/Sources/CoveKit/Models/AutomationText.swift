import Foundation

/// How a schedule, a time and a run read, in the desktop's words (`design/usecases/schedule-text.json`).
public enum AutomationText {
    /// The rule as one sentence, “Every weekday at 09:00”; its zone follows only when it is not this device's own.
    public static func rule(_ rule: Rule, zone: String, local: String = TimeZone.current.identifier) -> String {
        func zoned(_ text: String) -> String {
            zone == local
                ? text
                : format(
                    NSLocalizedString("COVE_RULE_ZONE", value: "%@ (%@)", comment: "A rule and its zone"), text, zone)
        }
        switch said(rule) {
        case .daily(let time):
            return zoned(format(NSLocalizedString("Every day at %@", comment: "Rule"), time))
        case .weekdays(let time):
            return zoned(format(NSLocalizedString("Every weekday at %@", comment: "Rule"), time))
        case .weekly(let weekly):
            return zoned(
                format(NSLocalizedString("Every %@ at %@", comment: "Rule"), days(weekly.days), weekly.time))
        case .every(let minutes):
            return every(minutes)
        case .once(let at):
            guard let parts = onceParts(at) else { return invalid }
            return format(
                NSLocalizedString("Once, %@", comment: "Rule"), zoned(moment(date: day(parts.date), time: parts.time)))
        case .cron(let expression):
            guard CronFields(expression) != nil else { return invalid }
            return zoned(format(NSLocalizedString("Cron %@", comment: "Rule"), expression))
        case .unknown:
            return invalid
        }
    }

    /// The rule in a row: “Weekdays 09:00”.
    public static func shortRule(_ rule: Rule) -> String {
        switch said(rule) {
        case .daily(let time):
            return format(NSLocalizedString("Daily %@", comment: "Rule"), time)
        case .weekdays(let time):
            return format(NSLocalizedString("Weekdays %@", comment: "Rule"), time)
        case .weekly(let weekly):
            return format(
                NSLocalizedString("COVE_DAYS_TIME", value: "%@ %@", comment: "Days and a time"), days(weekly.days),
                weekly.time)
        case .every(let minutes):
            return shortEvery(minutes)
        case .once(let at):
            return onceParts(at).map { shortDate($0.date, time: $0.time) } ?? invalid
        case .cron(let expression):
            return CronFields(expression) == nil ? invalid : NSLocalizedString("Cron", comment: "Rule")
        case .unknown:
            return invalid
        }
    }

    public static func every(_ minutes: Int) -> String {
        guard minutes.isMultiple(of: 60) else {
            return minutes == 1
                ? NSLocalizedString("Every minute", comment: "Rule")
                : format(NSLocalizedString("Every %lld minutes", comment: "Rule"), minutes)
        }
        return minutes == 60
            ? NSLocalizedString("Every hour", comment: "Rule")
            : format(NSLocalizedString("Every %lld hours", comment: "Rule"), minutes / 60)
    }

    private static func shortEvery(_ minutes: Int) -> String {
        guard minutes.isMultiple(of: 60) else {
            return minutes == 1
                ? NSLocalizedString("Every min", comment: "Rule")
                : format(NSLocalizedString("Every %lldm", comment: "Rule"), minutes)
        }
        return minutes == 60
            ? NSLocalizedString("Hourly", comment: "Rule")
            : format(NSLocalizedString("Every %lldh", comment: "Rule"), minutes / 60)
    }

    /// A time next to now: “Today 16:46”, “Mon 09:00”, the date once it is a week away.
    public static func near(_ date: Date, now: Date, in zone: TimeZone = .current) -> String {
        let calendar = Calendar.gregorian(in: zone)
        let parts = calendar.dateComponents([.hour, .minute], from: date)
        let time = ClockTime(hour: parts.hour ?? 0, minute: parts.minute ?? 0).text
        let days = calendar.dateComponents(
            [.day], from: calendar.startOfDay(for: now), to: calendar.startOfDay(for: date)
        ).day
        switch days ?? 0 {
        case -1: return format(NSLocalizedString("Yesterday %@", comment: "Time"), time)
        case 0: return format(NSLocalizedString("Today %@", comment: "Time"), time)
        case 1: return format(NSLocalizedString("Tomorrow %@", comment: "Time"), time)
        case -6...6:
            let weekday = weekdayName(calendar.component(.weekday, from: date) - 1)
            return format(
                NSLocalizedString("COVE_DAYS_TIME", value: "%@ %@", comment: "Days and a time"), weekday, time)
        default:
            return shortDate(calendar.dateComponents([.month, .day], from: date), time: time)
        }
    }

    /// What a run came to, in one sentence. `waiting`: its session needs an answer.
    public static func outcome(_ run: TaskRun, waiting: Bool = false) -> String {
        switch run.state {
        case .queued: return NSLocalizedString("COVE_RUN_QUEUED", value: "Queued", comment: "A run in the queue")
        case .running:
            return waiting
                ? NSLocalizedString("Needs action", comment: "Session state")
                : NSLocalizedString("COVE_RUN_RUNNING", value: "Running", comment: "A run under way")
        case .ok: return run.summary ?? NSLocalizedString("Succeeded", comment: "Run")
        case .failed: return failure(run)
        case .skipped:
            guard run.reason != nil else { return NSLocalizedString("Skipped", comment: "Run") }
            return format(NSLocalizedString("Skipped · %@", comment: "Run"), reason(run.reason))
        default: return NSLocalizedString("Stopped", comment: "Run")
        }
    }

    private static func failure(_ run: TaskRun) -> String {
        guard run.reason == "command_failed", let code = run.exitCode else { return run.summary ?? reason(run.reason) }
        guard let note = run.summary else { return format(NSLocalizedString("Exit code %lld", comment: "Run"), code) }
        return format(NSLocalizedString("Exit code %lld · %@", comment: "Run"), code, note)
    }

    /// Why a run did not end well. A launch can also fail with the name of an error there are no words for here.
    static func reason(_ name: String?) -> String {
        switch name {
        case "hub_offline": NSLocalizedString("hub offline", comment: "Why a run was skipped")
        case "hub_restarted": NSLocalizedString("Cut off when the hub restarted", comment: "Why a run failed")
        case "cancelled": NSLocalizedString("cancelled", comment: "Why a run was skipped")
        case "interrupted": NSLocalizedString("Interrupted", comment: "Why a run stopped")
        case "host_unreachable": NSLocalizedString("Device offline", comment: "Why a run failed")
        case "device_removed": NSLocalizedString("The device was removed", comment: "Why a run failed")
        case "node_outdated": NSLocalizedString("Cove on the device must be updated", comment: "Why a run failed")
        case "workspace_gone": NSLocalizedString("The folder is gone", comment: "Why a run failed")
        case "service_removed": NSLocalizedString("The model service was deleted", comment: "Why a run failed")
        case "agent_unavailable": NSLocalizedString("The agent is unavailable", comment: "Why a run failed")
        case "session_closed": NSLocalizedString("The session was closed", comment: "Why a run failed")
        case "session_error": NSLocalizedString("The session failed", comment: "Why a run failed")
        case "command_failed": NSLocalizedString("The command failed", comment: "Why a run failed")
        default: NSLocalizedString("Couldn’t start", comment: "Why a run failed")
        }
    }

    /// What a notification about a run says when the run said nothing itself.
    static func notification(_ kind: PushKind, reason name: String?) -> String {
        kind == .done ? NSLocalizedString("Succeeded", comment: "Run") : reason(name)
    }

    /// The name of an automation left without one: the first words of what it does.
    public static func name(from prompt: String) -> String {
        let first =
            prompt.trimmingCharacters(in: .whitespacesAndNewlines)
            .split(whereSeparator: { "\n;,\u{3002}\u{FF0C}\u{FF1B}".contains($0) }).first ?? ""
        return String(first.trimmingCharacters(in: .whitespaces).prefix(nameLength))
    }
    private static let nameLength = 24

    // MARK: Parts

    private static var invalid: String { NSLocalizedString("Invalid time", comment: "Rule") }

    /// A cron that is one of the simpler rules reads as that rule.
    private static func said(_ rule: Rule) -> Rule {
        guard case .cron(let expression) = rule else { return rule }
        return CronFields(expression)?.simpler ?? rule
    }

    private static func format(_ text: String, _ arguments: any CVarArg...) -> String {
        String(format: text, arguments: arguments)
    }

    /// Monday first, as the week reads in both languages here.
    private static func days(_ days: [Int]) -> String {
        days.sorted { ($0 + 6) % 7 < ($1 + 6) % 7 }.map(weekdayName)
            .joined(separator: NSLocalizedString("COVE_DAYS_SEPARATOR", value: ", ", comment: "Between weekdays"))
    }

    /// 0 is Sunday.
    public static func weekdayName(_ day: Int) -> String {
        switch day {
        case 1: NSLocalizedString("Mon", comment: "Weekday")
        case 2: NSLocalizedString("Tue", comment: "Weekday")
        case 3: NSLocalizedString("Wed", comment: "Weekday")
        case 4: NSLocalizedString("Thu", comment: "Weekday")
        case 5: NSLocalizedString("Fri", comment: "Weekday")
        case 6: NSLocalizedString("Sat", comment: "Weekday")
        default: NSLocalizedString("Sun", comment: "Weekday")
        }
    }

    private static func monthName(_ month: Int) -> String {
        switch month {
        case 1: NSLocalizedString("Jan", comment: "Month")
        case 2: NSLocalizedString("Feb", comment: "Month")
        case 3: NSLocalizedString("Mar", comment: "Month")
        case 4: NSLocalizedString("Apr", comment: "Month")
        case 5: NSLocalizedString("May", comment: "Month")
        case 6: NSLocalizedString("Jun", comment: "Month")
        case 7: NSLocalizedString("Jul", comment: "Month")
        case 8: NSLocalizedString("Aug", comment: "Month")
        case 9: NSLocalizedString("Sep", comment: "Month")
        case 10: NSLocalizedString("Oct", comment: "Month")
        case 11: NSLocalizedString("Nov", comment: "Month")
        default: NSLocalizedString("Dec", comment: "Month")
        }
    }

    private static let utc = TimeZone(identifier: "UTC") ?? .gmt

    private static func onceParts(_ at: String) -> (date: DateComponents, time: String)? {
        guard let date = LocalTime.date(at, in: utc) else { return nil }
        let parts = Calendar.gregorian(in: utc).dateComponents([.month, .day, .weekday, .hour, .minute], from: date)
        return (parts, ClockTime(hour: parts.hour ?? 0, minute: parts.minute ?? 0).text)
    }

    private static func day(_ date: DateComponents) -> String {
        format(
            NSLocalizedString("COVE_DATE", value: "%@, %@ %@", comment: "Weekday, month and day"),
            weekdayName((date.weekday ?? 1) - 1),
            monthName(date.month ?? 1), String(date.day ?? 1))
    }

    private static func shortDate(_ date: DateComponents, time: String) -> String {
        format(
            NSLocalizedString("COVE_DATE_TIME", value: "%@ %@, %@", comment: "Month, day and time"),
            monthName(date.month ?? 1),
            String(date.day ?? 1), time)
    }

    private static func moment(date: String, time: String) -> String {
        format(NSLocalizedString("COVE_MOMENT", value: "%@, %@", comment: "A date and a time"), date, time)
    }
}
