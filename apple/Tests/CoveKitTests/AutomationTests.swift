import AgentBridgeKit
import Foundation
import Testing

@testable import CoveKit

@Suite("Automations")
struct AutomationTests {
    private static let shanghai = TimeZone(identifier: "Asia/Shanghai") ?? .gmt

    private static func date(_ text: String) throws -> Date { try #require(Timestamp(rawValue: text).date) }

    private static func run(
        _ state: TaskRun.State, reason: String? = nil, summary: String? = nil, exitCode: Int? = nil
    ) -> TaskRun {
        TaskRun(
            id: "r", task: "t", plannedAt: "2026-12-05T01:00:00Z", trigger: .schedule, state: state, reason: reason,
            summary: summary, exitCode: exitCode)
    }

    // Tests have no catalog: they read the English the lookups fall back to. design/strings maps both languages.
    private struct ScheduleFixture: Decodable {
        struct Case: Decodable {
            struct Input: Decodable {
                let rule: Rule
                let timezone: String
                let localTimezone: String

                private enum CodingKeys: String, CodingKey {
                    case rule, timezone
                    case localTimezone = "local_timezone"
                }
            }
            struct Expected: Decodable {
                let detail: [String: String]
                let compact: [String: String]
            }
            let id: String
            let input: Input
            let expected: Expected
        }
        let cases: [Case]
    }

    @Test func rulesReadAsTheSharedCasesSay() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
        let data = try Data(contentsOf: root.appendingPathComponent("design/usecases/schedule-text.json"))
        let fixture = try JSONDecoder().decode(ScheduleFixture.self, from: data)
        #expect(!fixture.cases.isEmpty)
        for item in fixture.cases {
            let input = item.input
            #expect(
                AutomationText.rule(input.rule, zone: input.timezone, local: input.localTimezone)
                    == item.expected.detail["en"], "\(item.id)")
            #expect(AutomationText.shortRule(input.rule) == item.expected.compact["en"], "\(item.id)")
        }
    }

    @Test func cronFields() {
        #expect(CronFields("*/20 9-10 * * 1-5")?.minutes == [0, 20, 40])
        #expect(CronFields("0 9 * * 7")?.weekdays == [0])
        #expect(CronFields("5/10 * * * *")?.minutes == [5, 15, 25, 35, 45, 55])
        for wrong in ["61 * * * *", "* * *", "10-5 * * * *", "*/0 * * * *", "a * * * *", ""] {
            #expect(CronFields(wrong) == nil, "\(wrong)")
        }
        #expect(CronFields("0 9 1 * *")?.simpler == nil)
        #expect(CronFields("0 */6 * * *")?.simpler == .every(minutes: 360))
    }

    @Test func anotherKindKeepsTheClockTime() throws {
        let now = try Self.date("2026-12-05T10:30:00Z")
        let weekly = Rule.daily(time: "18:30").switched(to: .weekly, now: now, in: Self.shanghai)
        #expect(weekly == .weekly(.init(days: [1], time: "18:30")))
        #expect(weekly.switched(to: .once, now: now, in: Self.shanghai) == .once(at: "2026-12-06T18:30"))
        #expect(Rule.weekly(.init(days: [], time: "18:30")).isComplete == false)
        #expect(LocalTime.date("2026-12-08T10:00", in: Self.shanghai) == (try Self.date("2026-12-08T02:00:00Z")))
        #expect(LocalTime.date("soon", in: Self.shanghai) == nil)
    }

    @Test func timesNextToNow() throws {
        let now = try Self.date("2026-12-05T10:30:00Z")
        func near(_ text: String) throws -> String {
            AutomationText.near(try Self.date(text), now: now, in: Self.shanghai)
        }
        #expect(try near("2026-12-05T01:00:00Z") == "Today 09:00")
        #expect(try near("2026-12-05T17:00:00Z") == "Tomorrow 01:00")
        #expect(try near("2026-12-04T01:00:00Z") == "Yesterday 09:00")
        #expect(try near("2026-12-09T01:00:00Z") == "Wed 09:00")
        #expect(try near("2026-12-12T01:00:00Z") == "Dec 12, 09:00")
    }

    @Test func whatARunCameTo() {
        #expect(AutomationText.outcome(Self.run(.ok, summary: "Bumped 9")) == "Bumped 9")
        #expect(AutomationText.outcome(Self.run(.ok)) == "Succeeded")
        #expect(AutomationText.outcome(Self.run(.running), waiting: true) == "Needs action")
        #expect(AutomationText.outcome(Self.run(.failed, reason: "host_unreachable")) == "Device offline")
        // The name of an error there are no words for: the launch failed.
        #expect(AutomationText.outcome(Self.run(.failed, reason: "git_failed")) == "Couldn’t start")
        let command = Self.run(.failed, reason: "command_failed", summary: "p99 over", exitCode: 1)
        #expect(AutomationText.outcome(command) == "Exit code 1 · p99 over")
        #expect(AutomationText.outcome(Self.run(.skipped, reason: "hub_offline")) == "Skipped · hub offline")
        #expect(AutomationText.outcome(Self.run(.stopped, reason: "interrupted")) == "Stopped")
    }

    @Test func aNameComesFromTheFirstWords() {
        #expect(AutomationText.name(from: "  Run the tests; fix what fails") == "Run the tests")
        #expect(AutomationText.name(from: "\u{8DD1}\u{6D4B}\u{8BD5}\u{3002}\u{67E5}") == "\u{8DD1}\u{6D4B}\u{8BD5}")
        #expect(AutomationText.name(from: String(repeating: "a", count: 40)).count == 24)
        #expect(AutomationText.name(from: " \n") == "")
    }

    @Test func aNewerFirstPageKeepsTheOlderRunsBehindIt() {
        func run(_ id: String) -> TaskRun {
            var run = Self.run(.ok)
            run.id = id
            return run
        }
        let read = AppCoordinator.AutomationRunPage(runs: ["c", "b", "a"].map(run), next: "older")
        let page = read.refreshed(by: .init(runs: ["d", "c", "b"].map(run), next: "x"))
        #expect(page.runs.map(\.id) == ["d", "c", "b", "a"] && page.next == "older")
        // The whole history fits the first page, or nothing of it is known: it stands alone.
        #expect(read.refreshed(by: .init(runs: [run("d")], next: nil)).runs.map(\.id) == ["d"])
        #expect(read.refreshed(by: .init(runs: [run("z")], next: "y")).runs.map(\.id) == ["z"])
    }
}
