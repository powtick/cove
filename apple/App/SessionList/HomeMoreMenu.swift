import CoveKit
import SwiftUI

/// More (…) on a wide window: Devices, Automations, Plugins, then Settings; red when a domain has a device error, an
/// automation's unseen failure or a plugin that stopped, amber when the app needs an update. The item with the problem names it as the menu's
/// subtitle.
struct HomeMoreMenu: View {
    let coordinator: AppCoordinator
    let onOpenModule: (HomeModuleDestination) -> Void

    var body: some View {
        let updateDot = coordinator.appUpdate.state.showsSettingsDot
        let red = coordinator.hasDeviceModuleError || coordinator.hasFailedScheduledTask || coordinator.hasPluginProblem
        return Menu {
            Button {
                onOpenModule(.devices)
            } label: {
                Label("Devices", systemImage: "macbook.and.iphone")
                if coordinator.hasDeviceModuleError { Text("Device error") }
            }
            if coordinator.appStore.hasModule(.automations) {
                Button {
                    onOpenModule(.tasks)
                } label: {
                    Label("Automations", systemImage: "calendar.badge.clock")
                    if coordinator.hasFailedScheduledTask { Text("An automation failed") }
                }
            }
            if coordinator.appStore.hasModule(.plugins) {
                Button {
                    onOpenModule(.plugins)
                } label: {
                    Label("Plugins", systemImage: "puzzlepiece.extension")
                    if coordinator.hasPluginProblem { Text("A plugin needs attention") }
                }
            }
            Divider()
            Button {
                onOpenModule(.settings)
            } label: {
                Label("Settings", systemImage: "gearshape")
                if updateDot { Text("App update required") }
            }
        } label: {
            Image(systemName: "ellipsis")
                .font(CoveTheme.Typography.body)
                .foregroundStyle(CoveTheme.Colors.text)
                .coveIconFrame(CoveTheme.Size.hit)
                .background(.ultraThinMaterial, in: Circle())
                .overlay { Circle().strokeBorder(CoveTheme.Colors.glassEdge, lineWidth: CoveTheme.Size.hairline) }
                .overlay(alignment: .topTrailing) {
                    if red || updateDot {
                        StatusDotView(state: red ? .error : .waiting, size: CoveTheme.Size.dotSmall)
                    }
                }
        }
        .accessibilityLabel("More")
        .accessibilityIdentifier("home-more")
    }
}
