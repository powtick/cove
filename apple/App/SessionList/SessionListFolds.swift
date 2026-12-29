import CoveKit
import SwiftUI

/// How many sessions a session sent out, all the way down: tapped, it lists them under it or folds them again. Folded,
/// it has the dot of one that waits for the user or failed.
struct SentOutButton: View {
    let sent: SessionListRow.SentOut

    var body: some View {
        Button(action: sent.toggle) {
            HStack(spacing: CoveTheme.Space.tight) {
                if let call = sent.call { StatusDotView(state: call, size: CoveTheme.Size.dotSmall) }
                Text(verbatim: "\(sent.count)").monospacedDigit()
                ListChevron(open: sent.open)
            }
            .font(CoveTheme.Typography.footnote)
            .foregroundStyle(CoveTheme.Colors.text2)
            .padding(.horizontal, CoveTheme.Space.s1)
            .padding(.vertical, CoveTheme.Space.tight)
            .background(CoveTheme.Colors.fill, in: RoundedRectangle(cornerRadius: CoveTheme.Radius.item))
        }
        .buttonStyle(
            CoveButtonStyle(
                look: .init(
                    shape: RoundedRectangle(cornerRadius: CoveTheme.Radius.item), minimumHit: CoveTheme.Size.hit))
        )
        .fixedSize()
    }
}

/// “N more”: the sessions a repository leaves out; tapping it narrows the list to the repository, which has them all.
struct MoreSessionsRow: View {
    let count: Int
    let lead: SessionDotState?
    let onOpen: () -> Void

    private let columns = ListColumns()

    var body: some View {
        Button(action: onOpen) {
            HStack(spacing: CoveTheme.Space.s1) {
                Text("sessions.others \(count)")
                Spacer(minLength: 0)
                if let lead { RowStatusMark(state: lead) }
            }
            .font(CoveTheme.Typography.subheadline)
            .foregroundStyle(CoveTheme.Colors.text3)
            .padding(.leading, columns.session())
            .frame(maxWidth: .infinity, minHeight: CoveTheme.Size.hit, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.coveListRow)
    }
}

/// “Sessions in Topics N”: one row after the devices, folded; the dot of one that waits for the user or failed.
struct InTopicsRow: View {
    let count: Int
    let expanded: Bool
    let lead: SessionDotState?
    let toggle: () -> Void

    private let columns = ListColumns()

    var body: some View {
        Button(action: toggle) {
            HStack(spacing: CoveTheme.Space.s1) {
                Image(systemName: "list.bullet.indent")
                    .foregroundStyle(CoveTheme.Colors.text3)
                    .frame(width: columns.icon)
                Text("Sessions in Topics").lineLimit(1)
                Text(verbatim: "\(count)")
                    .font(CoveTheme.Typography.footnote)
                    .foregroundStyle(CoveTheme.Colors.text3)
                    .monospacedDigit()
                ListChevron(open: expanded)
                Spacer(minLength: 0)
                if let lead { RowStatusMark(state: lead) }
            }
            .font(CoveTheme.Typography.body)
            .foregroundStyle(CoveTheme.Colors.text2)
            .frame(maxWidth: .infinity, minHeight: CoveTheme.Size.hit, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.coveListRow)
        .accessibilityLabel(Text("Sessions in Topics") + Text(verbatim: " \(count)"))
        .accessibilityValue(expanded ? String(localized: "Expanded") : String(localized: "Collapsed"))
    }
}

/// Which repository the list is about (components §3): all of them, or one. Its menu has them by device, the ones with
/// sessions first; one with a session that waits for the user or failed has its dot, and so has the button while that
/// is in a repository the list leaves out.
struct RepoFilterRow: View {
    let choices: [RepoChoice]
    /// Whether to name the domains: several are shown.
    let several: Bool
    @Binding var repo: String?

    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.displayScale) private var displayScale

    private var picked: RepoChoice? { choices.first { $0.id == repo } }

    private var elsewhere: SessionDotState? {
        guard let picked else { return nil }
        return choices.filter { $0.id != picked.id }.compactMap(\.call).leadSession?.dotState
    }

    private var devices: [NavDevice] {
        var seen = Set<String>()
        return choices.map(\.device).filter { seen.insert($0.id).inserted }
    }

    var body: some View {
        HStack(spacing: CoveTheme.Space.s1) {
            Menu {
                picker(Text("Repository")) {
                    Label("All Repositories", systemImage: "folder").tag(String?.none)
                }
                ForEach(devices) { device in
                    picker(Text(verbatim: several ? "\(device.domainName) · \(device.name)" : device.name)) {
                        ForEach(choices.filter { $0.device.id == device.id }) { choice in
                            Label {
                                Text(verbatim: choice.name)
                            } icon: {
                                if let call = choice.call?.dotState {
                                    Image(
                                        uiImage: MenuDot.picture(call, dark: colorScheme == .dark, scale: displayScale))
                                } else {
                                    Image(systemName: "folder")
                                }
                            }
                            .tag(String?.some(choice.id))
                        }
                    }
                }
            } label: {
                HStack(spacing: CoveTheme.Space.s1) {
                    if let picked { Text(verbatim: picked.name) } else { Text("All Repositories") }
                    if let elsewhere { StatusDotView(state: elsewhere, size: CoveTheme.Size.dotSmall) }
                    Image(systemName: "chevron.down").font(CoveTheme.Typography.footnote)
                }
                .lineLimit(1)
                .modifier(FilterFace(strong: picked != nil))
            }
            .menuOrder(.fixed)
            .accessibilityLabel("Repository")
            .accessibilityValue(spokenValue)
            .accessibilityIdentifier("repo-filter")
            if picked != nil {
                Button {
                    repo = nil
                } label: {
                    Image(systemName: "xmark").font(CoveTheme.Typography.footnote).modifier(FilterFace(strong: false))
                }
                .buttonStyle(.covePill)
                .accessibilityLabel("All Repositories")
            }
            Spacer(minLength: 0)
        }
        .buttonStyle(.plain)
        // Not one element as wide as the row: its middle, where VoiceOver taps, is empty.
        .accessibilityElement(children: .contain)
    }

    private var spokenValue: Text {
        let name = picked?.name ?? String(localized: "All Repositories")
        guard let elsewhere else { return Text(verbatim: name) }
        return Text(verbatim: "\(name), \(CoveCopy.stateLabel(elsewhere, deviceOffline: false))")
    }

    private func picker(_ title: Text, @ViewBuilder content: () -> some View) -> some View {
        Picker(selection: $repo, content: content) { title }.pickerStyle(.inline)
    }
}

/// The filter's capsule: `chip` high, on `fill`, in a full touch target.
struct FilterFace: ViewModifier {
    let strong: Bool

    func body(content: Content) -> some View {
        content
            .font(strong ? CoveTheme.Typography.subheadlineMedium : CoveTheme.Typography.subheadline)
            .foregroundStyle(strong ? CoveTheme.Colors.text : CoveTheme.Colors.text2)
            .padding(.horizontal, CoveTheme.Space.s1Half)
            .frame(minHeight: CoveTheme.Size.chip)
            .background(CoveTheme.Colors.fill, in: Capsule())
            .frame(minHeight: CoveTheme.Size.hit)
            .contentShape(Rectangle())
    }
}

/// A status dot as a menu item's picture, in its own colour: a menu draws symbols in its text's.
enum MenuDot {
    @MainActor static func picture(_ state: SessionDotState, dark: Bool, scale: CGFloat) -> UIImage {
        let renderer = ImageRenderer(
            content: StatusDotView(state: state).padding(CoveTheme.Space.tight)
                .environment(\.colorScheme, dark ? .dark : .light))
        renderer.scale = scale
        return (renderer.uiImage ?? UIImage()).withRenderingMode(.alwaysOriginal)
    }
}
