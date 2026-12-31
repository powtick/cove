import CoveKit
import SwiftUI

struct InboxMark: View {
    let coordinator: AppCoordinator
    let item: InboxItem
    @ScaledMetric(relativeTo: .largeTitle) private var side = CoveTheme.Size.pluginRow
    private var badge: String? { item.plugin != nil && item.session == nil ? nil : item.agent }
    var body: some View {
        Group {
            if item.plugin == nil && item.task == nil && item.source != .automations, let agent = item.agent {
                AgentMarkView(agentID: agent, state: .unread)
            } else {
                ZStack(alignment: .bottomTrailing) {
                    if item.plugin != nil, let domain = coordinator.appStore.domain(id: item.id.domainID) {
                        PluginIconView(
                            coordinator: coordinator, domain: domain, icon: item.pluginIcon,
                            size: CoveTheme.Size.pluginRow)
                    } else {
                        Image("automation").resizable().scaledToFit().foregroundStyle(CoveTheme.Colors.badgeInk)
                            .padding(side * 0.18)
                            .frame(width: side, height: side).background(
                                CoveTheme.Colors.automation, in: RoundedRectangle(cornerRadius: side / 4))
                    }
                    if let badge {
                        let key = AgentMark.key(for: badge)
                        let colors = AgentBadge.colors(for: key)
                        AgentGlyph(agentID: badge, size: side * 0.34, tint: colors.ink)
                            .frame(width: side * 0.46, height: side * 0.46)
                            .background(Circle().fill(colors.ground))
                            .background(Circle().inset(by: -side * 0.04).blendMode(.destinationOut))
                            .offset(x: side * 0.14, y: side * 0.14)
                    }
                }.compositingGroup()
            }
        }.frame(minWidth: side, minHeight: side).opacity(item.seen ? CoveTheme.Opacity.idle : 1).accessibilityHidden(
            true)
    }
}
