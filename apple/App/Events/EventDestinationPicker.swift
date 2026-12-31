import CoveKit
import SwiftUI

/// Where something goes (design/inbox.md §6), on an event's card and in an automation. “Existing” only leads to the list
/// of what there is, `listing`: until one is picked there, nothing changed.
struct EventDestinationPicker: View {
    @Binding var destination: EventDestination
    let offers: EventOffers
    /// The domain has topics.
    let topics: Bool
    var automation = false
    @Binding var listing: EventDestination.Kind?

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
            Menu {
                choice(.newSession, automation ? "New each time" : "New")
                if automation { choice(.same, "The same one") }
                if offers.sessions || destination.session != nil { choice(.session, "Existing") }
            } label: {
                label("Session", checked: [.session, .newSession, .same].contains(mode))
            }
            if topics {
                let existing = offers.topics || destination.topic != nil
                if automation {
                    // It makes none.
                    if existing { choice(.topic, "Topic") }
                } else {
                    Menu {
                        choice(.newTopic, "New")
                        if existing { choice(.topic, "Existing") }
                    } label: {
                        label("Topic", checked: mode == .topic || mode == .newTopic)
                    }
                }
            }
        } label: {
            HStack(spacing: CoveTheme.Space.tight) {
                Text(name).lineLimit(1)
                Image(systemName: "chevron.down")
            }.frame(minHeight: CoveTheme.Size.hit)
        }
        .menuOrder(.fixed)
        .accessibilityIdentifier("event-destination")
        if let selected = destination.selected {
            Button {
                listing = mode == .topic ? .topic : .session
            } label: {
                HStack(spacing: CoveTheme.Space.tight) {
                    if let agent = selected.agent { AgentMarkImage(agentID: agent) }
                    Text(verbatim: selected.title.isEmpty ? String(localized: "Untitled") : selected.title).lineLimit(1)
                    Image(systemName: "chevron.down")
                }.frame(minHeight: CoveTheme.Size.hit)
            }.accessibilityIdentifier("event-existing")
        }
    }

    private func choice(_ value: EventDestination.Mode, _ name: LocalizedStringKey) -> some View {
        Button {
            switch value {
            case .session: listing = .session
            case .topic: listing = .topic
            default: destination.mode = value
            }
        } label: {
            label(name, checked: mode == value)
        }
    }

    @ViewBuilder private func label(_ name: LocalizedStringKey, checked: Bool) -> some View {
        if checked { Label(name, systemImage: "checkmark") } else { Text(name) }
    }
}

/// The sessions or topics there are, the last active first. A pick goes back with it, and so does nothing picked.
struct DestinationPage: View {
    @Binding private var destination: EventDestination
    @State private var list: DestinationList
    @State private var query = ""
    @Environment(\.dismiss) private var dismiss

    init(
        coordinator: AppCoordinator, domain: DomainModel, kind: EventDestination.Kind,
        destination: Binding<EventDestination>
    ) {
        _destination = destination
        let selected = kind == .topic ? destination.wrappedValue.topic : destination.wrappedValue.session
        _list = State(initialValue: DestinationList(kind, selected: selected, in: domain, using: coordinator))
    }

    private var topic: Bool { list.kind == .topic }
    private var selected: String? { (topic ? destination.topic : destination.session)?.id }

    var body: some View {
        List {
            ForEach(list.items) { item in
                Button {
                    destination.select(item, for: list.kind)
                    dismiss()
                } label: {
                    row(item)
                }
                .buttonStyle(.coveLabelRow)
                .accessibilityAddTraits(item.id == selected ? .isSelected : [])
                .task { await list.reached(item) }
            }
            if let failure = list.failure {
                FailureLine(
                    sentence: failure.sentence(String(localized: "Couldn't load the list")), details: failure.details,
                    again: { Task { await list.search(query) } })
            } else if !list.loaded {
                LoadingBarsView()
            } else if list.items.isEmpty {
                (topic ? Text("No matching topics") : Text("No matching sessions"))
                    .foregroundStyle(CoveTheme.Colors.text3)
            }
        }
        .navigationTitle(topic ? "Topic" : "Session")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.visible, for: .navigationBar)
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always))
        .task(id: query) {
            // What is typed in one go is asked for once.
            if !query.isEmpty { try? await Task.sleep(for: .milliseconds(120)) }
            if !Task.isCancelled { await list.search(query) }
        }
    }

    private func row(_ item: EventDestination.Choice) -> some View {
        HStack(spacing: CoveTheme.Space.s1) {
            if let agent = item.agent {
                AgentMarkView(agentID: agent)
            } else {
                Image(systemName: "list.bullet.indent").foregroundStyle(CoveTheme.Colors.text2)
            }
            VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
                Text(verbatim: item.title.isEmpty ? String(localized: "Untitled") : item.title)
                    .foregroundStyle(CoveTheme.Colors.text)
                if !item.detail.isEmpty {
                    Text(verbatim: item.detail).font(CoveTheme.Typography.footnote)
                        .foregroundStyle(CoveTheme.Colors.text2)
                }
            }
            Spacer(minLength: 0)
            if item.id == selected { Image(systemName: "checkmark").foregroundStyle(CoveTheme.Colors.accent) }
        }
        .frame(minHeight: CoveTheme.Size.row)
        .contentShape(Rectangle())
    }
}
