import CoveKit
import SwiftUI

/// The “Manage” tab (modules §1): the module pages first, then Settings. A row with a problem carries its dot; the
/// page itself says what is wrong.
struct ManageView: View {
    let coordinator: AppCoordinator

    var body: some View {
        List {
            Section {
                if coordinator.appStore.hasModule(.automations) {
                    row(
                        .tasks, "Automations", systemImage: nil,
                        problem: coordinator.hasFailedScheduledTask ? "An automation failed" : nil)
                }
                if coordinator.appStore.hasModule(.plugins) {
                    row(
                        .plugins, "Plugins", systemImage: "puzzlepiece.extension",
                        problem: coordinator.hasPluginProblem ? "A plugin needs attention" : nil)
                }
                row(
                    .devices, "Devices", systemImage: "macbook.and.iphone",
                    problem: coordinator.hasDeviceModuleError ? "Device error" : nil)
            }
            Section {
                row(
                    .settings, "Settings", systemImage: "gearshape",
                    problem: coordinator.appUpdate.state.showsSettingsDot ? "App update required" : nil,
                    state: .waiting)
            }
        }
        .navigationTitle("Manage")
        .toolbar { DomainFilterItem(coordinator: coordinator) }
    }

    private func row(
        _ module: HomeModuleDestination, _ title: LocalizedStringKey, systemImage: String?,
        problem: LocalizedStringKey?, state: SessionDotState = .error
    ) -> some View {
        NavigationLink(value: AppRoute.module(module)) {
            HStack(spacing: CoveTheme.Space.s1) {
                Label {
                    Text(title)
                } icon: {
                    if let systemImage { Image(systemName: systemImage) } else { Image("automation") }
                }.foregroundStyle(CoveTheme.Colors.text)
                Spacer()
                if problem != nil { StatusDotView(state: state, size: CoveTheme.Size.dot) }
            }
        }
        .accessibilityValue(problem.map { Text($0) } ?? Text(verbatim: ""))
    }
}

/// A module's own page, from Manage or a wide window's More.
struct ModulePage: View {
    let coordinator: AppCoordinator
    let module: HomeModuleDestination
    let onJoinDomain: (() -> Void)?
    let onOpen: (AppRoute) -> Void
    let onOpenPlugin: (AppRoute) -> Void

    var body: some View {
        switch module {
        case .devices: DevicesView(coordinator: coordinator, onJoinDomain: onJoinDomain)
        case .settings: SettingsView(coordinator: coordinator)
        case .tasks: AutomationsView(coordinator: coordinator) { onOpen(.automation($0)) }
        case .plugins: PluginsView(coordinator: coordinator, onOpen: onOpenPlugin)
        }
    }
}
