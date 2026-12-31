import CoveKit
import SwiftUI

/// Shared by the event composer and automation editor. Both lists stay scoped to the chosen domain.
struct EventDestinationPicker: View {
    let coordinator: AppCoordinator
    let domain: DomainModel
    @Binding var destination: EventDestination
    var automation = false
    @State private var sessions = DestinationList(.session)
    @State private var topics = DestinationList(.topic)
    @State private var showing: EventDestination.Kind?

    private var mode: EventDestination.Mode { destination.mode }
    private var name: LocalizedStringKey {
        switch mode {
        case .newSession: automation ? "A new session each time" : "New Session"
        case .newTopic: "New Topic"
        case .session: "Existing Session"
        case .topic: "Existing Topic"
        case .same: "The same session"
        }
    }

    var body: some View {
        Menu {
            if automation {
                choice(.newSession, "A new session each time")
                choice(.same, "The same session")
                if sessions.available || destination.session != nil { choice(.session, "Existing Session") }
                if domain.hasModule(.topics) && (topics.available || destination.topic != nil) {
                    choice(.topic, "Existing Topic")
                }
            } else {
                Menu {
                    choice(.newSession, "New")
                    if sessions.available || destination.session != nil { choice(.session, "Existing") }
                } label: {
                    label("Session", checked: mode == .session || mode == .newSession)
                }
                if domain.hasModule(.topics) {
                    Menu {
                        choice(.newTopic, "New")
                        if topics.available || destination.topic != nil { choice(.topic, "Existing") }
                    } label: {
                        label("Topic", checked: mode == .topic || mode == .newTopic)
                    }
                }
            }
        } label: {
            HStack(spacing: CoveTheme.Space.tight) {
                Text(name)
                Image(systemName: "chevron.down")
            }.frame(minHeight: CoveTheme.Size.hit)
        }
        .accessibilityIdentifier("event-destination")
        .task(id: domain.id) {
            sessions = DestinationList(.session)
            topics = DestinationList(.topic)
            await sessions.search("", in: domain, using: coordinator)
            if domain.hasModule(.topics) { await topics.search("", in: domain, using: coordinator) }
        }
        .sheet(item: $showing) { kind in
            DestinationResults(
                coordinator: coordinator, domain: domain, list: kind == .topic ? topics : sessions,
                selected: destination.selected?.id
            ) { item in
                destination.select(item, for: kind)
                showing = nil
            }
        }
        if mode == .session || mode == .topic {
            Button {
                showing = mode == .topic ? .topic : .session
            } label: {
                HStack(spacing: CoveTheme.Space.tight) {
                    if let agent = destination.selected?.agent { AgentMarkImage(agentID: agent) }
                    if let selected = destination.selected {
                        Text(verbatim: selected.title).lineLimit(1)
                    } else if mode == .topic {
                        Text("Choose a Topic")
                    } else {
                        Text("Choose a Session")
                    }
                    Image(systemName: "chevron.down")
                }.frame(minHeight: CoveTheme.Size.hit)
            }.accessibilityIdentifier("event-existing")
        }
    }

    private func choice(_ value: EventDestination.Mode, _ name: LocalizedStringKey) -> some View {
        Button {
            destination.mode = value
            if value == .session { showing = .session }
            if value == .topic { showing = .topic }
        } label: {
            label(name, checked: mode == value)
        }
    }

    @ViewBuilder private func label(_ name: LocalizedStringKey, checked: Bool) -> some View {
        if checked { Label(name, systemImage: "checkmark") } else { Text(name) }
    }
}

private struct DestinationResults: View {
    let coordinator: AppCoordinator
    let domain: DomainModel
    let list: DestinationList
    let selected: String?
    let pick: (EventDestination.Choice) -> Void
    @State private var query = ""
    @Environment(\.dismiss) private var dismiss
    private var topic: Bool { list.kind == .topic }
    var body: some View {
        NavigationStack {
            List {
                ForEach(list.items) { item in
                    Button {
                        pick(item)
                    } label: {
                        HStack(spacing: CoveTheme.Space.s1) {
                            if let agent = item.agent { AgentMarkImage(agentID: agent) }
                            VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
                                Text(verbatim: item.title)
                                if !item.detail.isEmpty {
                                    Text(verbatim: item.detail).font(CoveTheme.Typography.footnote).foregroundStyle(
                                        CoveTheme.Colors.text2)
                                }
                            }
                            Spacer()
                            if item.id == selected {
                                Image(systemName: "checkmark").foregroundStyle(CoveTheme.Colors.accent)
                            }
                        }
                        .contentShape(Rectangle())
                    }.buttonStyle(.plain)
                        .task { await list.reached(item, in: domain, using: coordinator) }
                }
                if list.loading {
                    ProgressView()
                } else if list.failed {
                    Text("Couldn't load the details").foregroundStyle(CoveTheme.Colors.err)
                } else if list.items.isEmpty {
                    if topic { Text("No matching topics") } else { Text("No matching sessions") }
                }
            }
            .navigationTitle(topic ? Text("Choose a Topic") : Text("Choose a Session"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always))
            .task(id: query) { await list.search(query, in: domain, using: coordinator) }
        }
    }
}
