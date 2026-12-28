import CoveKit
import SwiftUI

/// Trailing swipe actions on home list rows: none declare `.destructive`, because `more` opens a sheet and
/// `closeSession` / `restore` wait for a hub update instead of letting `List` delete one row immediately.
enum HomeSwipeAction: CaseIterable {
    case more, closeSession, restore

    @ViewBuilder
    func button(_ action: @escaping () -> Void) -> some View {
        switch self {
        case .more:
            Button(action: action) { Text("More") }
        case .closeSession:
            Button(action: action) { Text("Close Session") }
                .tint(CoveTheme.Colors.err)
        case .restore:
            Button(action: action) { Text("Restore") }
                .tint(CoveTheme.Colors.accent)
        }
    }
}

/// The list's columns (components §2), growing with the text. Devices, repositories and worktrees start at its edge:
/// the chevron, then the folder or the branch glyph; a session's mark is under the names, one more step in for each
/// session that sent it out.
struct ListColumns: DynamicProperty {
    @ScaledMetric(relativeTo: .footnote) private var chevronSize = CoveTheme.Size.iconSm
    @ScaledMetric(relativeTo: .body) private var iconSize = CoveTheme.Size.mark

    /// Further senders than these no longer step in: the title needs the width.
    private static let deepest = 4

    var icon: CGFloat { iconSize }
    var chevron: CGFloat { chevronSize + CoveTheme.Space.s1 }
    private var step: CGFloat { iconSize + CoveTheme.Space.s1 }

    func session(depth: Int = 0) -> CGFloat { chevron + step + CGFloat(min(depth, Self.deepest)) * step }
}

/// The disclosure of a row: points right when folded, down when open.
struct ListChevron: View {
    let open: Bool

    var body: some View {
        Image(systemName: "chevron.right")
            .font(CoveTheme.Typography.footnote)
            .foregroundStyle(CoveTheme.Colors.text3)
            .rotationEffect(.degrees(open ? 90 : 0))
    }
}

/// The SF Symbol drawn for a device's hardware (design/tokens/marks.js `HARDWARE_MARKS`).
extension Hardware {
    var symbol: String {
        switch self {
        case .laptop: "laptopcomputer"
        case .mini: "macmini"
        case .studio: "macstudio"
        case .server: "server.rack"
        case .desktop: "desktopcomputer"
        }
    }
}

/// “Pinned”: the pin and the word, a caption like the devices'; tapping folds it.
struct PinsRow: View {
    let expanded: Bool
    let lead: SessionDotState?
    let toggle: () -> Void

    var body: some View {
        CaptionRow(expanded: expanded, folds: true, lead: lead, toggle: toggle) {
            Image(systemName: "pin").foregroundStyle(CoveTheme.Colors.text3)
        } name: {
            Text("Pinned")
        }
        .accessibilityLabel("Pinned")
    }
}

/// A device: its domain's logo (its hardware mark while one domain is shown) and its name, “Offline” at the end when
/// its node is away.
struct DeviceRow: View {
    let coordinator: AppCoordinator
    let device: NavDevice
    let expanded: Bool
    let lead: SessionDotState?
    let toggle: () -> Void

    @ScaledMetric(relativeTo: .footnote) private var logo = CoveTheme.Size.icon

    /// The domain to name: none while only one is shown.
    private var domain: DomainModel? {
        let store = coordinator.appStore
        return store.shownDomains.count > 1 ? store.domain(id: device.domainID) : nil
    }

    private var spoken: String {
        let place = domain == nil ? device.name : "\(device.domainName) · \(device.name)"
        return device.online ? place : "\(place), \(String(localized: "Offline"))"
    }

    var body: some View {
        CaptionRow(expanded: expanded, folds: !device.repos.isEmpty, lead: lead, toggle: toggle) {
            if let domain {
                DomainMark(coordinator: coordinator, domain: domain, size: logo)
            } else {
                Image(systemName: device.hardware.symbol).foregroundStyle(CoveTheme.Colors.text3)
            }
        } name: {
            Text(verbatim: device.name).truncationMode(.middle)
        } end: {
            if !device.online { Text("Offline").foregroundStyle(CoveTheme.Colors.text3) }
        }
        .accessibilityLabel(Text(verbatim: spoken))
    }
}

/// A caption over the rows of a device, or over Pinned. The row is as tall as a repository's; the list puts the rest
/// of its `device` slot above it.
private struct CaptionRow<Mark: View, Name: View, End: View>: View {
    let expanded: Bool
    let folds: Bool
    let lead: SessionDotState?
    let toggle: () -> Void
    @ViewBuilder let mark: Mark
    @ViewBuilder let name: Name
    @ViewBuilder let end: End

    @ScaledMetric(relativeTo: .footnote) private var slot = CoveTheme.Size.icon

    init(
        expanded: Bool, folds: Bool, lead: SessionDotState?, toggle: @escaping () -> Void,
        @ViewBuilder mark: () -> Mark, @ViewBuilder name: () -> Name, @ViewBuilder end: () -> End = { EmptyView() }
    ) {
        self.expanded = expanded
        self.folds = folds
        self.lead = lead
        self.toggle = toggle
        self.mark = mark()
        self.name = name()
        self.end = end()
    }

    var body: some View {
        Button(action: toggle) {
            HStack(spacing: CoveTheme.Space.s1) {
                mark.frame(width: slot)
                name.lineLimit(1)
                if folds { ListChevron(open: expanded) }
                Spacer(minLength: 0)
                end
                if let lead { RowStatusMark(state: lead) }
            }
            .font(CoveTheme.Typography.footnote)
            .foregroundStyle(CoveTheme.Colors.text2)
            .frame(maxWidth: .infinity, minHeight: CoveTheme.Size.hit, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.coveListRow)
        .disabled(!folds)
        .accessibilityValue(
            !folds ? "" : expanded ? String(localized: "Expanded") : String(localized: "Collapsed"))
    }
}

/// A repository: tapping anywhere folds it when it has rows under it (a repository with nothing under
/// it does nothing on tap); swiping left reveals “More” to open its sheet.
struct RepoRow: View {
    let repo: NavRepo
    let expanded: Bool
    let lead: SessionDotState?
    let underPins: Bool
    let failure: ProjectFailure?
    let toggle: () -> Void
    let details: () -> Void

    private let columns = ListColumns()
    @State private var showsFailure = false
    /// The label's width and the name's own, for a pinned name's cap.
    @State private var rowWidth: CGFloat = 0
    @State private var nameWidth: CGFloat = 0

    /// Under Pinned the name keeps at most three fifths of the row; the place, then the branch, give way first.
    private var nameCap: CGFloat? {
        underPins && rowWidth > 0 ? min(nameWidth, rowWidth * CoveTheme.Size.pinnedNameShare) : nil
    }

    private var canFold: Bool { !repo.branches.isEmpty }

    private var accessibilityText: String {
        let title = [repo.group.repoName, repo.primaryBranch].compactMap { $0 }.joined(separator: " · ")
        return "\(title), \(repo.domainName) · \(repo.deviceName)"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
            rowContent
            if let failure {
                Button {
                    showsFailure.toggle()
                } label: {
                    HStack {
                        Text(ProjectFailureText.message(failure, device: repo.deviceName))
                            .fixedSize(horizontal: false, vertical: true)
                        Text("Details").fixedSize()
                    }.frame(minHeight: CoveTheme.Size.hit)
                }.buttonStyle(.coveListRow).font(CoveTheme.Typography.footnote)
                if showsFailure {
                    Text(verbatim: failure.details).font(CoveTheme.Typography.code).textSelection(.enabled)
                }
            }
        }
        .onChange(of: failure) { _, _ in showsFailure = false }
        .errorMotion(failure != nil)
        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            HomeSwipeAction.more.button(details)
        }
    }

    private var rowContent: some View {
        Group {
            if canFold {
                Button(action: toggle) { label }
                    .buttonStyle(.coveListRow)
                    .accessibilityValue(expanded ? String(localized: "Expanded") : String(localized: "Collapsed"))
            } else {
                label.accessibilityElement(children: .combine)
            }
        }
        .accessibilityLabel(Text(verbatim: accessibilityText))
    }

    private var label: some View {
        HStack(spacing: 0) {
            ListChevron(open: expanded)
                .opacity(canFold ? 1 : 0)
                .frame(width: columns.chevron, alignment: .leading)
            HStack(spacing: CoveTheme.Space.s1) {
                Image(systemName: "folder").foregroundStyle(CoveTheme.Colors.text2).frame(width: columns.icon)
                Text(verbatim: repo.group.repoName).truncationMode(.middle).lineLimit(1)
                    .frame(width: nameCap, alignment: .leading)
                    .layoutPriority(1)
                    .background {
                        Text(verbatim: repo.group.repoName).fixedSize().hidden()
                            .onGeometryChange(for: CGFloat.self) {
                                $0.size.width
                            } action: {
                                nameWidth = $0
                            }
                    }
                if let branch = repo.primaryBranch {
                    Text(verbatim: "· \(branch)")
                        .font(CoveTheme.Typography.footnote)
                        .foregroundStyle(CoveTheme.Colors.text3)
                        .lineLimit(1)
                        .layoutPriority(underPins ? 0.5 : 0)
                }
                Spacer(minLength: 0)
                if underPins {
                    Text(verbatim: "\(repo.domainName) · \(repo.deviceName)")
                        .font(CoveTheme.Typography.footnote)
                        .foregroundStyle(CoveTheme.Colors.text3)
                        .lineLimit(1)
                }
                if let lead { RowStatusMark(state: lead) }
            }
            .font(CoveTheme.Typography.bodyMedium)
            .foregroundStyle(CoveTheme.Colors.text)
            .frame(maxWidth: .infinity, minHeight: CoveTheme.Size.hit, alignment: .leading)
            .onGeometryChange(for: CGFloat.self) {
                $0.size.width
            } action: {
                rowWidth = $0
            }
        }
        .contentShape(Rectangle())
    }
}

enum ProjectFailureText {
    static func message(_ error: ProjectFailure, device: String) -> String {
        switch error.reason {
        case .openSessions(let count): String(localized: "Couldn't remove project: \(count) sessions still open")
        case .offline: String(localized: "Couldn't remove project: \(device) is offline")
        case .other: String(localized: "Couldn't remove project")
        }
    }
}

/// An extra worktree (or the primary checkout once moved below one): chevron, branch glyph in the folder's column
/// and the branch name; tapping anywhere folds its sessions, swiping left reveals “More” to open its sheet.
struct WorktreeRow: View {
    let branch: NavBranch
    let repo: NavRepo
    let expanded: Bool
    let lead: SessionDotState?
    let toggle: () -> Void
    let details: () -> Void

    private let columns = ListColumns()

    var body: some View {
        Button(action: toggle) {
            HStack(spacing: 0) {
                ListChevron(open: expanded)
                    .frame(width: columns.chevron, alignment: .leading)
                HStack(spacing: CoveTheme.Space.s1) {
                    Image(systemName: branch.primary ? "arrow.branch" : "arrow.triangle.branch")
                        .foregroundStyle(CoveTheme.Colors.text3)
                        .frame(width: columns.icon)
                    Text(verbatim: branch.group.branch).truncationMode(.middle).lineLimit(1)
                    Spacer(minLength: 0)
                    if let lead { RowStatusMark(state: lead) }
                }
                .font(CoveTheme.Typography.subheadline)
                .foregroundStyle(CoveTheme.Colors.text2)
                .frame(maxWidth: .infinity, minHeight: CoveTheme.Size.hit, alignment: .leading)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.coveListRow)
        .accessibilityLabel(Text(verbatim: "\(repo.group.repoName) · \(branch.group.branch)"))
        .accessibilityValue(expanded ? String(localized: "Expanded") : String(localized: "Collapsed"))
        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            HomeSwipeAction.more.button(details)
        }
    }
}

/// Active session row (`design/components.md` §1, §2): one step in, agent mark, title, how many it sent out, where it
/// works or its topic when nothing above it says so, its status mark at the end. Swiping left closes it; there is no
/// long-press menu (a hold reorders).
struct SessionListRow: View {
    /// The sessions it sent out: how many, whether they are listed under it, and folded, the one that waits or failed.
    struct SentOut {
        let count: Int
        let open: Bool
        let call: SessionDotState?
        let toggle: () -> Void
    }

    let entry: SessionListEntry
    let isSelected: Bool
    var leading: CGFloat?
    var note = ""
    var sent: SentOut?
    let onOpen: () -> Void
    let onClose: () -> Void

    private let columns = ListColumns()
    @ScaledMetric(relativeTo: .body) private var markSize = CoveTheme.Size.mark

    private var spoken: String {
        let name = entry.spokenLabel(state: CoveCopy.stateLabel(entry.dotState, deviceOffline: entry.deviceOffline))
        return note.isEmpty ? name : "\(name), \(note)"
    }

    var body: some View {
        // The number is a button of its own, so the row's lies under the words.
        HStack(spacing: CoveTheme.Space.s1) {
            AgentMarkView(agentID: entry.agent, state: entry.dotState, size: markSize).allowsHitTesting(false)
            SessionRowLabel(
                title: entry.displayTitle, color: titleColor,
                font: entry.dotState == .unread ? CoveTheme.Typography.bodyMedium : CoveTheme.Typography.body,
                fills: sent == nil && note.isEmpty
            )
            .allowsHitTesting(false)
            if let sent { SentOutButton(sent: sent) }
            if sent != nil || !note.isEmpty { Spacer(minLength: 0) }
            if !note.isEmpty {
                Text(verbatim: note)
                    .font(CoveTheme.Typography.footnote)
                    .foregroundStyle(CoveTheme.Colors.text3)
                    .lineLimit(1)
                    .allowsHitTesting(false)
            }
            RowStatusMark(state: entry.dotState).allowsHitTesting(false)
        }
        .padding(.vertical, CoveTheme.Space.tight)
        .padding(.leading, leading ?? columns.session())
        .frame(minHeight: CoveTheme.Size.row)
        .background {
            Button(action: onOpen) {
                RoundedRectangle(cornerRadius: CoveTheme.Radius.row)
                    .fill(isSelected ? CoveTheme.Colors.sel : .clear)
                    .padding(.vertical, CoveTheme.Space.tight)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.coveListRow)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: spoken))
        .accessibilityValue(
            sent.map { $0.open ? String(localized: "Expanded") : String(localized: "Collapsed") } ?? ""
        )
        .accessibilityAddTraits(isSelected ? [.isButton, .isSelected] : .isButton)
        .accessibilityAction(.default, onOpen)
        .accessibilityActions {
            if let sent { Button("Sent out \(sent.count)", action: sent.toggle) }
        }
        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            if entry.archivedAt == nil {
                HomeSwipeAction.closeSession.button(onClose)
            }
        }
    }

    /// Inactive and unreachable sessions use the same secondary label as their faded mark.
    var titleColor: Color {
        if entry.archivedAt != nil { return CoveTheme.Colors.text3 }
        return entry.dotState == .offline || entry.dotState == .none ? CoveTheme.Colors.text2 : CoveTheme.Colors.text
    }
}

/// Archived session row inside the collapsible Archive section (`design/components.md` §1, §3): a faded mark and the
/// title, nothing at the end. Swipe to restore a conversation.
struct ArchivedSessionRow: View {
    let entry: SessionListEntry
    let onOpen: () -> Void
    let onRestore: () -> Void

    private let columns = ListColumns()
    @ScaledMetric(relativeTo: .body) private var markSize = CoveTheme.Size.mark

    var body: some View {
        Button(action: onOpen) {
            HStack(spacing: CoveTheme.Space.s1) {
                AgentMarkView(agentID: entry.agent, state: SessionDotState.none, size: markSize)

                SessionRowLabel(
                    title: entry.displayTitle,
                    color: CoveTheme.Colors.text2, font: CoveTheme.Typography.body)
            }
            .padding(.vertical, CoveTheme.Space.tight)
            .padding(.leading, columns.chevron)
            .frame(minHeight: CoveTheme.Size.row)
            .contentShape(Rectangle())
        }
        .buttonStyle(.coveListRow)
        .swipeActions(edge: .trailing, allowsFullSwipe: true) {
            if entry.hasChat { HomeSwipeAction.restore.button(onRestore) }
        }
    }
}

/// A session title: one line, two at accessibility sizes.
struct SessionRowLabel: View {
    let title: String
    let color: Color
    let font: Font
    /// Whether it takes all the width: not with something right after it.
    var fills = true
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        Text(verbatim: title)
            .font(font)
            .foregroundStyle(color)
            .lineLimit(typeSize.isAccessibilitySize ? 2 : 1)
            .frame(maxWidth: fills ? .infinity : nil, alignment: .leading)
    }
}

/// The status mark at a row's end (components §1), centred in a cell as wide as the spinner so dots and the spinner
/// line up down the list; nothing for a seen state.
struct RowStatusMark: View {
    let state: SessionDotState
    @ScaledMetric(relativeTo: .body) private var dotSize = CoveTheme.Size.dot
    @ScaledMetric(relativeTo: .body) private var cell = CoveTheme.Size.spin

    var body: some View {
        StatusDotView(state: state, size: dotSize)
            .frame(width: cell, height: cell)
    }
}
