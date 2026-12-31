import CoveKit
import SwiftUI

/// The installation's preferences and links, followed by its newest events.
struct PluginEventsView: View {
    let coordinator: AppCoordinator
    let domain: DomainModel
    let plugin: String
    let type: PluginEventType
    @State var feed: PluginEventFeed
    @State private var rule: PluginInboxRule?
    @State private var busy = false
    @State private var failure: PluginFailure?
    @State private var editor: AutomationEditorModel?
    @Environment(\.eventRoutes) private var routes

    private var version: Int? { domain.plugins.items[plugin]?.version }
    private var related: [CoveTask] {
        domain.automations.filter { task in
            task.triggers.contains { trigger in
                guard let choice = PluginEventSelection(trigger) else { return false }
                return choice.plugin == plugin && choice.types.contains(type.type)
            }
        }
    }

    var body: some View {
        List {
            if domain.hasModule(.inbox) {
                Section {
                    Toggle("Put in Inbox", isOn: Binding(get: { rule != nil }, set: { save($0 ? [] : nil) }))
                    if let rule {
                        EventSourceMenu(name: type.sourceName, observed: feed.sources, selected: rule.sources ?? []) {
                            save($0)
                        }
                    }
                }.disabled(busy)
            }
            if let failure {
                FailureLine(
                    sentence: failure.sentence(String(localized: "Couldn't change the plugin")),
                    details: failure.details)
            }
            if domain.hasModule(.automations) {
                Section {
                    ForEach(related, id: \.id) { task in
                        NavigationLink {
                            AutomationPage(
                                coordinator: coordinator, id: .init(domainID: domain.id, taskID: task.id),
                                onOpenSession: { routes?.jump($0) }, onOpen: { _ in })
                        } label: {
                            LabeledContent("Automations") { Text(verbatim: task.name) }
                        }
                    }
                    Button("New Automation", systemImage: "plus") {
                        let form = AutomationEditorModel(coordinator: coordinator, domainID: domain.id)
                        form.event = .init(plugin: plugin, types: [type.type])
                        form.name = type.name
                        form.box.draftText = type.prompt ?? ""
                        editor = form
                    }
                }
            }
            Section {
                ForEach(feed.items, id: \.id) { event in
                    NavigationLink {
                        EventCardView(
                            coordinator: coordinator,
                            model: .init(coordinator: coordinator, domain: domain, plugin: plugin, id: event.id),
                            fallback: event.title)
                    } label: {
                        PluginEventRow(domain: domain, event: event)
                    }
                    .onAppear { Task { await feed.reached(event) } }
                }
                if let failure = feed.failure {
                    FailureLine(
                        sentence: failure.sentence(String(localized: "Couldn't load events")), details: failure.details)
                } else if feed.isLoaded, feed.items.isEmpty {
                    Text("No events yet").foregroundStyle(CoveTheme.Colors.text3)
                }
            }
        }
        .listStyle(.insetGrouped)
        .navigationTitle(type.name)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            Button("Send Test Event", systemImage: "flask") {
                Task {
                    do throws(PluginFailure) {
                        try await coordinator.sendTestEvent(plugin, type: type.type, in: domain)
                        await feed.reload()
                    } catch { failure = error }
                }
            }
        }
        .sheet(item: $editor) { AutomationEditor(model: $0) }
        .task(id: version) { await load() }
        .refreshable { await load() }
    }

    private func load() async {
        do {
            let detail = try await coordinator.pluginDetails(plugin, in: domain)
            if !busy { rule = detail.inbox?.first { $0.type == type.type } }
        } catch { failure = error }
        await feed.reload()
    }

    private func save(_ selected: [PluginAccount]?) {
        guard let version, !busy else { return }
        let before = rule
        let sources = selected?.isEmpty == false ? selected : nil
        rule = selected.map { _ in .init(type: type.type, sources: sources) }
        busy = true
        failure = nil
        Task {
            defer { busy = false }
            do throws(PluginFailure) {
                try await coordinator.setEventInbox(
                    plugin, version: version, rule: .init(type: type.type, sources: sources, enabled: selected != nil),
                    in: domain)
            } catch {
                rule = before
                failure = error
            }
        }
    }
}

struct EventSourceMenu: View {
    let name: String?
    let observed: [PluginAccount]
    let selected: [PluginAccount]
    let change: ([PluginAccount]) -> Void
    var body: some View {
        let choices = PluginEventSelection.choices(observed: observed, selected: selected)
        if choices.count > 1 || !selected.isEmpty {
            Menu {
                Button {
                    change([])
                } label: {
                    if selected.isEmpty { Label("All", systemImage: "checkmark") } else { Text("All") }
                }
                ForEach(choices, id: \.id) { source in
                    let current = selected.contains { $0.id == source.id }
                    Button {
                        change(current ? selected.filter { $0.id != source.id } : selected + [source])
                    } label: {
                        if current { Label(source.name, systemImage: "checkmark") } else { Text(verbatim: source.name) }
                    }
                }
            } label: {
                LabeledContent {
                    if selected.isEmpty {
                        Text("All")
                    } else {
                        Text(verbatim: selected.map(\.name).joined(separator: " · "))
                    }
                } label: {
                    Text(verbatim: name ?? String(localized: "plugin.source"))
                }
            }
            .accessibilityIdentifier("event-sources")
        }
    }
}

private struct PluginEventRow: View {
    let domain: DomainModel
    let event: PluginEvent
    @Environment(\.dynamicTypeSize) private var size
    @Environment(\.eventRoutes) private var routes

    var body: some View {
        let large = size.isAccessibilitySize
        let layout =
            large ? AnyLayout(VStackLayout(alignment: .leading)) : AnyLayout(HStackLayout(spacing: CoveTheme.Space.s1))
        layout {
            Text(verbatim: event.title).font(CoveTheme.Typography.body).lineLimit(large ? nil : 1).frame(
                maxWidth: .infinity, alignment: .leading)
            if let actor = event.actor {
                Text(verbatim: actor.name).foregroundStyle(CoveTheme.Colors.text2).lineLimit(large ? nil : 1)
            }
            if event.test == true { Text("Test") }
            if let id = event.session, let session = domain.sessions[id] {
                Button {
                    routes?.jump(.init(domainID: domain.id, sessionID: id))
                } label: {
                    AgentMarkImage(agentID: session.summary.agent.id)
                    Text(verbatim: session.summary.title ?? "").lineLimit(large ? nil : 1)
                }.buttonStyle(.borderless)
            } else if event.entry != nil {
                Text("Needs Action").fixedSize(horizontal: !large, vertical: false)
            }
            if let source = event.source {
                if large {
                    Text(verbatim: source.name)
                } else {
                    ViewThatFits(in: .horizontal) {
                        Text(verbatim: source.name).fixedSize()
                        Color.clear.frame(width: 0, height: 0)
                    }
                }
            }
            TimelineView(.everyMinute) { context in
                Text(verbatim: CoveCopy.shortTime(iso: event.at.rawValue, now: context.date))
            }
            .frame(minWidth: large ? nil : CoveTheme.Size.hit, alignment: .trailing)
            .foregroundStyle(CoveTheme.Colors.text3).layoutPriority(1)
        }
        .font(CoveTheme.Typography.footnote)
        .lineLimit(large ? nil : 1)
    }
}
