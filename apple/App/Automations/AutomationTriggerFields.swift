import CoveKit
import SwiftUI

/// When it runs: the repeat and its fields, the next times, and what happens when a run is still under way.
struct AutomationTriggerFields: View {
    @Bindable var model: AutomationEditorModel

    var body: some View {
        Section("Trigger") {
            Picker("Repeat", selection: kind) {
                ForEach(Rule.Kind.allCases) { Text($0.title).tag(Optional($0)) }
                if offersEvents { Text("Event").tag(nil as Rule.Kind?) }
            }
            .task(id: model.domain?.plugins.sorted.map(\.version)) {
                guard let domain = model.domain, let coordinator = model.coordinator else { return }
                await domain.plugins.loadSenders(in: domain, using: coordinator)
            }
            if let event = model.event, let domain = model.domain, let coordinator = model.coordinator {
                AutomationEventFields(model: model, domain: domain, coordinator: coordinator, selection: event)
            } else {
                RuleFields(model: model)
                if model.rule.isRepeatedAtAClock { zone }
                if !model.rule.isComplete || model.neverRuns {
                    Text("Invalid time").foregroundStyle(CoveTheme.Colors.err)
                } else if !model.times.isEmpty {
                    LabeledContent("Next runs") {
                        VStack(alignment: .trailing) {
                            ForEach(model.times, id: \.self) { NearTime(date: $0) }
                        }
                    }
                }
            }
        }
        .task(id: Asked(rule: model.event == nil ? model.rule : nil, zone: model.zone)) { await model.loadTimes() }
        Section {
            Picker("While one is running", selection: $model.whileRunning) {
                Text("Queue").tag(WhileRunning.queue)
                Text("Skip").tag(WhileRunning.skip)
                if model.canRunSeveral {
                    ForEach(2...10, id: \.self) { Text("Up to \($0) at once").tag(WhileRunning.atOnce($0)) }
                }
            }
        }
    }

    /// A plugin has to send some, and a command takes none.
    private var offersEvents: Bool {
        model.event != nil || (!model.isCommand && model.domain?.plugins.senders.isEmpty == false)
    }

    private struct Asked: Equatable {
        let rule: Rule?
        let zone: String
    }

    private var kind: Binding<Rule.Kind?> {
        Binding(
            get: { model.event == nil ? model.rule.formKind : nil },
            set: { kind in
                if let kind {
                    model.event = nil
                    model.rule = model.rule.switched(to: kind, now: Date(), in: model.timeZone)
                } else if model.event == nil, let first = model.domain?.plugins.senders.first {
                    first.kinds.first.map { model.pick($0, of: first) }
                }
            })
    }

    private var zone: some View {
        NavigationLink {
            TimeZonePage(zone: $model.zone)
        } label: {
            LabeledContent("Time zone", value: model.zone)
        }
    }
}

extension Rule.Kind {
    fileprivate var title: LocalizedStringKey {
        switch self {
        case .daily: "Daily"
        case .weekdays: "Weekdays"
        case .weekly: "Weekly"
        case .every: "Interval"
        case .once: "Once"
        case .cron: "Cron"
        }
    }
}

extension Rule {
    /// Every N counts from the hour, the same in every zone.
    fileprivate var isRepeatedAtAClock: Bool { if case .every = self { false } else { true } }
}

private struct RuleFields: View {
    @Bindable var model: AutomationEditorModel

    var body: some View {
        switch model.rule {
        case .daily, .weekdays:
            clock
        case .weekly(let weekly):
            WeekdayRow(days: weekly.days) { model.rule = .weekly(.init(days: $0, time: weekly.time)) }
            clock
        case .every(let minutes):
            Picker(
                "Every", selection: Binding(get: { minutes }, set: { model.rule = .every(minutes: $0) })
            ) {
                ForEach(Set(Rule.intervals + [minutes]).sorted(), id: \.self) { step in
                    Text(verbatim: AutomationText.every(step)).tag(step)
                }
            }
        case .once(let at):
            DatePicker(
                "Date",
                selection: Binding(
                    get: { LocalTime.date(at, in: model.timeZone) ?? Date() },
                    set: { model.rule = .once(at: LocalTime.text($0, in: model.timeZone)) })
            )
            .environment(\.timeZone, model.timeZone)
        case .cron(let expression):
            LabeledContent("Cron expression") {
                TextField("", text: Binding(get: { expression }, set: { model.rule = .cron(expr: $0) }))
                    .accessibilityLabel("Cron expression")
                    .font(CoveTheme.Typography.code)
                    .keyboardType(.asciiCapable)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .multilineTextAlignment(.trailing)
            }
        case .unknown:
            EmptyView()
        }
    }

    /// The rule's clock is the task's zone's: the picker only edits its hour and minute, on a day without a zone.
    private var clock: some View {
        DatePicker(
            "At",
            selection: Binding(
                get: {
                    let time = model.rule.clockTime ?? ClockTime(hour: 9, minute: 0)
                    return Date(timeIntervalSinceReferenceDate: Double(time.hour * 60 + time.minute) * 60)
                },
                set: { date in
                    let minutes = Int(date.timeIntervalSinceReferenceDate / 60)
                    let ofDay = ((minutes % 1440) + 1440) % 1440
                    model.rule = model.rule.at(ClockTime(hour: ofDay / 60, minute: ofDay % 60))
                }),
            displayedComponents: .hourAndMinute
        )
        .environment(\.timeZone, .gmt)
    }
}

/// Seven toggles in a row, Monday first.
private struct WeekdayRow: View {
    let days: [Int]
    let onChange: ([Int]) -> Void

    private static let week = [1, 2, 3, 4, 5, 6, 0]

    var body: some View {
        HStack(spacing: 0) {
            ForEach(Self.week, id: \.self) { day in
                let on = days.contains(day)
                Button {
                    onChange(on ? days.filter { $0 != day } : days + [day])
                } label: {
                    Text(verbatim: AutomationText.weekdayName(day))
                        .font(CoveTheme.Typography.footnoteMedium)
                        .foregroundStyle(on ? CoveTheme.Colors.onAccent : CoveTheme.Colors.text2)
                        .lineLimit(1)
                        .frame(width: CoveTheme.Size.chip, height: CoveTheme.Size.chip)
                        .background(on ? CoveTheme.Colors.accent : CoveTheme.Colors.fill2, in: Circle())
                        .frame(maxWidth: .infinity, minHeight: CoveTheme.Size.hit)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.coveCircle)
                .accessibilityAddTraits(on ? .isSelected : [])
            }
        }
        // The seven stand in one row at every text size; the rule above reads them in words.
        .dynamicTypeSize(...DynamicTypeSize.large)
        .alignmentGuide(.listRowSeparatorLeading) { $0[.leading] }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Days")
    }
}

private struct TimeZonePage: View {
    @Binding var zone: String

    @Environment(\.dismiss) private var dismiss
    @State private var query = ""

    private var zones: [String] {
        let all = Set(TimeZone.knownTimeZoneIdentifiers + ["UTC", zone]).sorted()
        let wanted = query.replacing(" ", with: "_")
        return wanted.isEmpty ? all : all.filter { $0.localizedCaseInsensitiveContains(wanted) }
    }

    var body: some View {
        ScrollViewReader { list in
            List(zones, id: \.self) { name in
                Button {
                    zone = name
                    dismiss()
                } label: {
                    HStack {
                        Text(verbatim: name)
                            .foregroundStyle(CoveTheme.Colors.text)
                        Spacer()
                        if name == zone { Image(systemName: "checkmark").foregroundStyle(CoveTheme.Colors.text) }
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.coveLabelRow)
                .accessibilityAddTraits(name == zone ? .isSelected : [])
            }
            .onAppear { list.scrollTo(zone, anchor: .center) }
        }
        .searchable(text: $query, prompt: Text("Search"))  // design-lint: allow H13
        .autocorrectionDisabled()
        .textInputAutocapitalization(.never)
        .navigationTitle("Time zone")
        .navigationBarTitleDisplayMode(.inline)
    }
}
