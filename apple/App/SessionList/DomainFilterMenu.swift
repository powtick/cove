import CoveKit
import SwiftUI

/// The domain filter (modules §1 “Domain filter”): the filtered domain's logo, or every domain's together. Its menu
/// picks one domain or all of them, for every page at once. On a narrow window it is at the top left of both tabs
/// (`DomainFilterItem`); on a wide one it stands beside More.
struct DomainFilterMenu: View {
    let coordinator: AppCoordinator

    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.displayScale) private var displayScale

    var body: some View {
        let store = coordinator.appStore
        let only = store.scopeID.flatMap(store.domain(id:))
        Menu {
            Picker(
                "Domain", selection: Binding(get: { store.scopeID }, set: { coordinator.setDomainFilter($0) })
            ) {
                Text("All Domains").tag(String?.none)
                ForEach(store.domains) { domain in
                    Label {
                        Text(verbatim: domain.record.name)
                    } icon: {
                        Image(
                            uiImage: DomainFace(
                                look: DomainLook(coordinator: coordinator, domain: domain),
                                size: CoveTheme.Size.domainItem
                            ).picture(dark: colorScheme == .dark, scale: displayScale))
                    }
                    .tag(String?.some(domain.id))
                }
            }
        } label: {
            Group {
                if let only {
                    DomainMark(coordinator: coordinator, domain: only, size: CoveTheme.Size.domain)
                } else {
                    DomainMarks(coordinator: coordinator, domains: store.domains)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .contentShape(.circle)
        }
        .menuOrder(.fixed)
        // The button shows four at most, the menu all of them.
        .loadsLogos(of: store.domains, coordinator)
        .buttonStyle(.plain)
        .accessibilityLabel("Domain")
        .accessibilityValue(only.map { Text(verbatim: $0.record.name) } ?? Text("All Domains"))
        .accessibilityIdentifier("domain-filter")
    }
}

/// The filter at the top left of a tab's own page, with no glass behind the logo.
struct DomainFilterItem: ToolbarContent {
    let coordinator: AppCoordinator

    var body: some ToolbarContent {
        if coordinator.appStore.hasDomainFilter {
            ToolbarItem(placement: .topBarLeading) {
                DomainFilterMenu(coordinator: coordinator)
                    .frame(width: CoveTheme.Size.domainGroup, height: CoveTheme.Size.domainGroup)
            }
            .sharedBackgroundVisibility(.hidden)
        }
    }
}
