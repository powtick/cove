import CoveKit
import SwiftUI

/// The installation's preferences and links, followed by its newest events.
struct PluginEventsView: View {
    let coordinator: AppCoordinator
    let domain: DomainModel
    let plugin: String
    let type: PluginEventType
    @State private var account: String?
    private var accounts: [Plugin.Account] { domain.plugins.items[plugin]?.availableAccounts ?? [] }
    @State private var feed: PluginEventFeed
    @State private var rule: EventRule
    @State private var failure: PluginFailure?
    @State private var editor: AutomationEditorModel?
    @Environment(\.eventRoutes) private var routes

    init(coordinator: AppCoordinator, domain: DomainModel, plugin: String, type: PluginEventType) {
        (self.coordinator, self.domain, self.plugin, self.type) = (coordinator, domain, plugin, type)
        _feed = State(
            initialValue: PluginEventFeed(coordinator: coordinator, domain: domain, plugin: plugin, type: type.type))
        _rule = State(
            initialValue: EventRule(coordinator: coordinator, domain: domain, plugin: plugin, type: type.type))
    }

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
                    Toggle("Put in Inbox", isOn: Binding(get: { rule.shown != nil }, set: { rule.turn($0) }))
                    if !rule.failedOnSources { refused }
                    // Only once the hub has it: refused, it was never there.
                    if let now = rule.now {
                        EventSourceMenu(
                            name: type.sourceName, accounts: accounts, account: (rule.shown ?? now).account,
                            observed: feed.sources,
                            selected: (rule.shown ?? now).sources ?? []
                        ) { rule.take($0) }
                        if rule.failedOnSources { refused }
                    }
                }.disabled(!domain.isReachable)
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
                    Button {
                        let form = AutomationEditorModel(coordinator: coordinator, domainID: domain.id)
                        form.event = .init(plugin: plugin, types: [type.type])
                        form.name = type.name
                        form.box.draftText = type.prompt ?? ""
                        editor = form
                    } label: {
                        Label {
                            Text("New Automation").foregroundStyle(CoveTheme.Colors.text)
                        } icon: {
                            Image(systemName: "plus").foregroundStyle(CoveTheme.Colors.text2)
                        }
                    }
                    .buttonStyle(.coveLabelRow)
                }
            }
            if let failure {
                FailureLine(
                    sentence: failure.sentence(String(localized: "Couldn't change the plugin")),
                    details: failure.details)
            }
            Section {
                if accounts.count > 1 { PluginAccountMenu(accounts: accounts, value: account, select: filter) }
                ForEach(feed.items, id: \.id) { event in
                    NavigationLink {
                        EventCardView(
                            coordinator: coordinator, domain: domain, plugin: plugin, id: event.id, entry: event.entry,
                            fallback: event.title)
                    } label: {
                        PluginEventRow(domain: domain, event: event, showAccount: accounts.count > 1)
                    }
                    .onAppear { Task { await feed.reached(event) } }
                }
                if let failure = feed.failure {
                    FailureLine(
                        sentence: failure.sentence(String(localized: "Couldn't load events")), details: failure.details,
                        again: { Task { await feed.again() } })
                } else if !feed.isLoaded {
                    LoadingBarsView()
                } else if feed.items.isEmpty {
                    Text("No events yet").foregroundStyle(CoveTheme.Colors.text3)
                }
            }
        }
        .listStyle(.insetGrouped)
        .navigationTitle(type.name)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if accounts.count > 1 {
                Menu("Send Test Event", systemImage: "flask") {
                    ForEach(accounts, id: \.slot) { member in Button(member.name) { send(member.id) } }
                }
            } else {
                Button("Send Test Event", systemImage: "flask") { send(accounts.first?.id) }
            }
        }
        .onChange(of: accounts.map(\.id)) { _, ids in
            if let account, !ids.contains(account) || ids.count < 2 { filter(nil) }
        }
        .sheet(item: $editor) { AutomationEditor(model: $0) }
        .task(id: version) { await load() }
        .refreshable { await load() }
    }

    private func filter(_ id: String?) {
        account = id
        feed = PluginEventFeed(coordinator: coordinator, domain: domain, plugin: plugin, account: id, type: type.type)
        Task { await feed.reload() }
    }
    private func send(_ id: String?) {
        Task {
            failure = nil
            do throws(PluginFailure) {
                try await coordinator.sendTestEvent(plugin, account: id, type: type.type, in: domain)
                await feed.reload()
            } catch { failure = error }
        }
    }
    /// The press was refused: said under what was pressed.
    @ViewBuilder private var refused: some View {
        if let failure = rule.failure {
            FailureLine(
                sentence: failure.sentence(String(localized: "Couldn't change the plugin")), details: failure.details)
        }
    }

    private func load() async {
        if let detail = try? await coordinator.pluginDetails(plugin, in: domain) { rule.read(detail.inbox) }
        await feed.reload()
    }
}

struct EventSourceMenu: View {
    let name: String?
    var accounts: [Plugin.Account] = []
    var account: String?
    let observed: [PluginAccount]
    let selected: [PluginAccount]
    let change: ([PluginAccount]) -> Void
    var body: some View {
        let choices = PluginEventSelection.choices(observed: observed, selected: selected)
        if account != nil || choices.count > 1 || !selected.isEmpty || (accounts.count > 1 && !choices.isEmpty) {
            let scope = account.flatMap { id in accounts.first { $0.id == id }?.name ?? id }
            let picked = selected.map { source in
                [accounts.count > 1 ? accounts.first { $0.id == source.account }?.name : nil, source.name].compactMap {
                    $0
                }.joined(separator: " · ")
            }.joined(separator: String(localized: "plugin.comma"))
            MenuRow(
                title: name ?? String(localized: "plugin.source"),
                value: selected.isEmpty ? (scope ?? String(localized: "All")) : picked, truncation: .tail
            ) {
                Group {
                    Button {
                        change([])
                    } label: {
                        if selected.isEmpty && account == nil {
                            Label("All", systemImage: "checkmark")
                        } else {
                            Text("All")
                        }
                    }
                    if accounts.count > 1 {
                        ForEach(accounts, id: \.slot) { member in
                            let group = choices.filter { $0.account == member.id }
                            if !group.isEmpty { Section(member.name) { items(group) } }
                        }
                    } else {
                        items(choices)
                    }
                }
                // Several can be picked in one go.
                .menuActionDismissBehavior(.disabled)
            }
            .accessibilityIdentifier("event-sources")
        }
    }
    private func items(_ values: [PluginAccount]) -> some View {
        ForEach(values, id: \.self) { source in
            let current = selected.contains { $0.id == source.id && $0.account == source.account }
            Button {
                change(
                    current
                        ? selected.filter { $0.id != source.id || $0.account != source.account } : selected + [source])
            } label: {
                if current { Label(source.name, systemImage: "checkmark") } else { Text(verbatim: source.name) }
            }
        }
    }
}

/// What it says and when, and under it how far it is, who it is from and where it came from.
private struct PluginEventRow: View {
    let domain: DomainModel
    let event: PluginEvent
    var showAccount = false
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        let large = size.isAccessibilitySize
        let session = event.session.flatMap { domain.sessions[$0] }?.summary
        let state =
            session.map { $0.title ?? String(localized: "Untitled") }
            ?? (event.session == nil && event.entry != nil ? String(localized: "Needs Action") : nil)
        let test = event.test == true ? String(localized: "Test") : nil
        let about = [showAccount ? event.account?.name : nil, test, state, event.actor?.name, event.source?.name]
            .compactMap(\.self).joined(separator: " · ")
        let head =
            large
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: CoveTheme.Space.tight))
            : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: CoveTheme.Space.s1))
        VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
            head {
                Text(verbatim: event.title).font(CoveTheme.Typography.body)
                    .frame(maxWidth: .infinity, alignment: .leading)
                EventTime(event: event)
            }
            HStack(spacing: CoveTheme.Space.tight) {
                if let session {
                    // No taller than its line: every row is as high as the next.
                    AgentMarkView(agentID: session.agent.id, size: CoveTheme.Size.icon)
                        .padding(.vertical, -CoveTheme.Space.tight)
                }
                Text(verbatim: about)
            }
            .font(CoveTheme.Typography.footnote).foregroundStyle(CoveTheme.Colors.text2)
        }
        .lineLimit(large ? nil : 1)
        .accessibilityElement(children: .combine)
    }
}
