import CoveKit
import SwiftUI

extension EnvironmentValues {
    @Entry var eventDomainID: String? = nil
}

struct EventAttachments: View {
    @Environment(\.pluginCoordinator) private var coordinator
    @Environment(\.eventDomainID) private var domainID
    let events: [DeliveredEvent]
    @State private var selected: DeliveredEvent?

    var body: some View {
        ForEach(events) { e in
            Button {
                selected = e
            } label: {
                HStack(spacing: CoveTheme.Space.s1) {
                    if let coordinator, let domainID, let domain = coordinator.appStore.domain(id: domainID) {
                        PluginIconView(
                            coordinator: coordinator, domain: domain, icon: e.icon, size: CoveTheme.Size.pluginRow)
                    }
                    VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
                        Text(verbatim: e.title).font(CoveTheme.Typography.body).foregroundStyle(CoveTheme.Colors.text)
                            .lineLimit(2)
                        let test = e.test ? String(localized: "Test") : nil
                        Text(
                            verbatim: [test, e.actor, e.source, TimeFormatter.clockTime(iso: e.at)].compactMap(\.self)
                                .filter { !$0.isEmpty }.joined(separator: " · ")
                        )
                        .font(CoveTheme.Typography.footnote).foregroundStyle(CoveTheme.Colors.text3)
                    }
                }
                .padding(CoveTheme.Space.s1)
                .background(CoveTheme.Colors.surface, in: RoundedRectangle(cornerRadius: CoveTheme.Radius.row))
            }.buttonStyle(.plain)
        }
        .sheet(item: $selected) { event in
            if let coordinator, let domainID, let domain = coordinator.appStore.domain(id: domainID) {
                NavigationStack {
                    EventCardView(
                        coordinator: coordinator,
                        model: PluginEventCard(
                            coordinator: coordinator, domain: domain, plugin: event.plugin, id: event.id),
                        fallback: event.title)
                }
            }
        }
    }
}
