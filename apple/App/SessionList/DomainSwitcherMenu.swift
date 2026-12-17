import CoveKit
import SwiftUI

/// The large home title collapses to the navigation bar as it scrolls offscreen.
struct DomainSwitcherMenu: View {
    let coordinator: AppCoordinator
    let compact: Bool
    var maxWidth: CGFloat = .infinity
    let onSwitch: (String) -> Void
    let onJoin: () -> Void
    @Environment(\.displayScale) private var scale
    @Environment(\.colorScheme) private var scheme
    @Environment(\.horizontalSizeClass) private var sizeClass

    var body: some View {
        let store = coordinator.appStore
        if let current = store.currentDomain {
            let dot = coordinator.otherDomainsUrgentDot
            Menu {
                Picker("Domain", selection: Binding(get: { current.id }, set: { onSwitch($0) })) {
                    ForEach(store.domains) { domain in
                        Label {
                            Text(verbatim: domain.record.name)
                        } icon: {
                            menuIcon(domain)
                        }
                        .accessibilityValue(status(domain.domainMenuDot))
                        .tag(domain.id)
                    }
                }
                .pickerStyle(.inline)
                Divider()
                Button(action: onJoin) { Label("Join Domain", systemImage: "plus") }
            } label: {
                if compact {
                    menuLabel(for: current, dot: dot)
                        .capped(.horizontal, at: maxWidth)
                } else {
                    menuLabel(for: current, dot: dot)
                }
            }
            .buttonStyle(.plain)
            .accessibilityLabel(Text("Domain, \(current.record.name)"))
            .accessibilityValue(status(dot, other: true))
        }
    }

    private func menuLabel(for current: DomainModel, dot: SessionDotState) -> some View {
        HStack(spacing: CoveTheme.Space.s1) {
            if sizeClass == .regular {
                DomainMark(name: current.record.name)
                    .opacity(current.isUnavailable ? CoveTheme.Opacity.idle : 1)
                    .fixedSize()
            }
            Text(verbatim: current.record.name)
                .font(compact ? CoveTheme.Typography.headline : CoveTheme.Typography.largeTitle)
                .lineLimit(compact ? 1 : nil)
                .truncationMode(.tail)
                .fixedSize(horizontal: false, vertical: true)
            Image(systemName: "chevron.down")
                .font(compact ? CoveTheme.Typography.footnote : CoveTheme.Typography.subheadlineMedium)
                .foregroundStyle(CoveTheme.Colors.text3)
                .fixedSize()
            if dot != .none { StatusDotView(state: dot, size: CoveTheme.Size.dotSmall).fixedSize() }
        }
        .foregroundStyle(CoveTheme.Colors.text)
        .frame(maxWidth: compact ? nil : .infinity, minHeight: CoveTheme.Size.hit, alignment: .leading)
        .contentShape(Rectangle())
    }

    // System menus accept a single image per choice. Keep the role dot attached to the neutral mark.
    private func menuIcon(_ domain: DomainModel) -> Image? {
        let mark = DomainMark(name: domain.record.name)
            .overlay(alignment: .topTrailing) {
                if domain.domainMenuDot != .none {
                    StatusDotView(state: domain.domainMenuDot, size: CoveTheme.Size.dot)
                }
            }
            .environment(\.colorScheme, scheme)
        let renderer = ImageRenderer(content: mark)
        renderer.scale = scale
        return renderer.uiImage.map { Image(uiImage: $0).renderingMode(.original) }
    }

    private func status(_ dot: SessionDotState, other: Bool = false) -> Text {
        switch dot {
        case .waiting: other ? Text("Waiting in another domain") : Text("sessions waiting")
        case .error: other ? Text("Another domain has an error") : Text("error")
        case .offline: Text("unavailable")
        default: Text(verbatim: "")
        }
    }
}

private struct DomainMark: View {
    let name: String
    /// The first letter or digit, upper-cased (one CJK character stays as it is); "?" when there is none.
    private var initial: String {
        name.trimmingCharacters(in: .whitespacesAndNewlines).first { $0.isLetter || $0.isNumber }
            .map { String($0).uppercased() } ?? "?"
    }
    var body: some View {
        Text(verbatim: initial)
            .font(CoveTheme.Typography.footnoteMedium)
            .foregroundStyle(CoveTheme.Colors.text)
            .frame(width: CoveTheme.Size.markLarge, height: CoveTheme.Size.markLarge)
            .background(CoveTheme.Colors.fill2, in: RoundedRectangle(cornerRadius: CoveTheme.Radius.row))
            .overlay {
                RoundedRectangle(cornerRadius: CoveTheme.Radius.row)
                    .strokeBorder(CoveTheme.Colors.hair, lineWidth: CoveTheme.Size.hairline)
            }
    }
}
