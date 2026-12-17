import CoveKit
import SwiftUI

/// A destructive swipe tells List to delete one row immediately. These actions wait for a hub update, which can
/// also change the worktree and the archive.
enum HomeSwipeAction: CaseIterable {
    case closeSession, restore

    func button(_ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            switch self {
            case .closeSession: Text("Close Session")
            case .restore: Text("Restore")
            }
        }
        .tint(self == .restore ? CoveTheme.Colors.accent : CoveTheme.Colors.err)
    }
}

/// The SF Symbol drawn for a device row's hardware (design/tokens/marks.js `HARDWARE_MARKS`).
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

/// A caption over its rows: Pinned (with the pin) or a domain's name and a thin rule to the edge. Tapping folds it;
/// folded, a chevron after the name and its most urgent mark at the end.
struct SectionCaptionRow: View {
    let title: String
    var pin = false
    let expanded: Bool
    let lead: SessionDotState
    let toggle: () -> Void

    @ScaledMetric(relativeTo: .subheadline) private var slot = CoveTheme.Size.heading

    var body: some View {
        Button(action: toggle) {
            HStack(spacing: CoveTheme.Space.s1) {
                if pin { Image(systemName: "pin") }
                Text(verbatim: title).lineLimit(1)
                if !expanded || pin {
                    Image(systemName: expanded ? "chevron.down" : "chevron.right")
                        .font(CoveTheme.Typography.footnote)
                }
                if pin {
                    Spacer()
                } else {
                    Rectangle().fill(CoveTheme.Colors.hair).frame(height: CoveTheme.Size.stroke)
                }
                if !expanded, lead != .none { RowStatusMark(state: lead) }
            }
            .font(CoveTheme.Typography.subheadlineSemibold)
            .foregroundStyle(CoveTheme.Colors.text3)
            .padding(.bottom, CoveTheme.Space.s1)
            .frame(maxWidth: .infinity, minHeight: slot, alignment: .bottomLeading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.coveListRow)
        .accessibilityLabel(Text(verbatim: title))
        .accessibilityValue(expanded ? String(localized: "Expanded") : String(localized: "Collapsed"))
    }
}

/// A device: its hardware mark and name, the chevron after the name, “Offline” at the end when its node is away. The
/// row is as tall as a repository's; the list puts the rest of its `device` slot above it.
struct DeviceRow: View {
    let device: NavDevice
    let expanded: Bool
    let lead: SessionDotState
    let toggle: () -> Void

    @ScaledMetric(relativeTo: .body) private var icon = CoveTheme.Size.mark

    var body: some View {
        Button(action: toggle) {
            HStack(spacing: CoveTheme.Space.s1) {
                Image(systemName: device.hardware.symbol)
                    .foregroundStyle(CoveTheme.Colors.text2)
                    .frame(width: icon)
                Text(verbatim: device.name).truncationMode(.middle).lineLimit(1)
                if !device.repos.isEmpty {
                    Image(systemName: expanded ? "chevron.down" : "chevron.right")
                        .font(CoveTheme.Typography.footnote)
                        .foregroundStyle(CoveTheme.Colors.text3)
                }
                Spacer(minLength: 0)
                if !device.online {
                    Text("Offline").font(CoveTheme.Typography.footnote).foregroundStyle(CoveTheme.Colors.text3)
                }
                if !expanded, lead != .none { RowStatusMark(state: lead) }
            }
            .font(CoveTheme.Typography.bodyMedium)
            .foregroundStyle(CoveTheme.Colors.text)
            .frame(maxWidth: .infinity, minHeight: CoveTheme.Size.hit, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.coveListRow)
        .accessibilityLabel(
            device.online ? Text(verbatim: device.name) : Text("\(device.name), \(String(localized: "Offline"))")
        )
        .accessibilityValue(
            device.repos.isEmpty ? "" : expanded ? String(localized: "Expanded") : String(localized: "Collapsed"))
    }
}

/// A repository one indent in: the chevron folds it; its name (folder, name and “· branch” of its primary checkout,
/// under Pinned also where it is) opens its sheet.
struct RepoRow: View {
    let repo: NavRepo
    let expanded: Bool
    let underPins: Bool
    let failure: ProjectFailure?
    let toggle: () -> Void
    let details: () -> Void

    @ScaledMetric(relativeTo: .footnote) private var chevron = CoveTheme.Size.iconSm
    @ScaledMetric(relativeTo: .body) private var icon = CoveTheme.Size.mark
    @State private var showsFailure = false
    /// The label's width and the name's own, for a pinned name's cap.
    @State private var rowWidth: CGFloat = 0
    @State private var nameWidth: CGFloat = 0

    /// Under Pinned the name keeps at most three fifths of the row; the place, then the branch, give way first.
    private var nameCap: CGFloat? {
        underPins && rowWidth > 0 ? min(nameWidth, rowWidth * CoveTheme.Size.pinnedNameShare) : nil
    }

    var body: some View {
        VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
            HStack(spacing: 0) {
                Button(action: toggle) {
                    Image(systemName: "chevron.right")
                        .font(CoveTheme.Typography.footnote)
                        .foregroundStyle(CoveTheme.Colors.text3)
                        .rotationEffect(.degrees(expanded ? 90 : 0))
                        .opacity(repo.branches.isEmpty ? 0 : 1)
                        .frame(width: chevron + CoveTheme.Space.s1, height: CoveTheme.Size.hit)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.coveListRow)
                .disabled(repo.branches.isEmpty)
                .accessibilityLabel(expanded ? String(localized: "Collapse") : String(localized: "Expand"))
                Button(action: details) {
                    HStack(spacing: CoveTheme.Space.s1) {
                        Image(systemName: "folder").foregroundStyle(CoveTheme.Colors.text2).frame(width: icon)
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
                        if !expanded, repo.lead != .none { RowStatusMark(state: repo.lead) }
                    }
                    .font(CoveTheme.Typography.bodyMedium)
                    .foregroundStyle(CoveTheme.Colors.text)
                    .frame(maxWidth: .infinity, minHeight: CoveTheme.Size.hit, alignment: .leading)
                    .onGeometryChange(for: CGFloat.self) {
                        $0.size.width
                    } action: {
                        rowWidth = $0
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.coveListRow)
                .accessibilityLabel(
                    Text(
                        verbatim: [repo.group.repoName, repo.primaryBranch].compactMap { $0 }.joined(separator: " · "))
                )
                .accessibilityValue(Text(verbatim: "\(repo.domainName) · \(repo.deviceName)"))
                .accessibilityHint("Shows where it is and starts a session there")
            }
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

/// An extra worktree (or the primary checkout once moved below one): a branch glyph in the folder's column and the
/// branch; tapping opens its sheet.
struct WorktreeRow: View {
    let branch: NavBranch
    let repo: NavRepo
    let details: () -> Void

    @ScaledMetric(relativeTo: .footnote) private var chevron = CoveTheme.Size.iconSm
    @ScaledMetric(relativeTo: .body) private var icon = CoveTheme.Size.mark

    var body: some View {
        Button(action: details) {
            HStack(spacing: CoveTheme.Space.s1) {
                Image(systemName: "arrow.triangle.branch")
                    .foregroundStyle(CoveTheme.Colors.text3)
                    .frame(width: icon)
                Text(verbatim: branch.group.branch).truncationMode(.middle).lineLimit(1)
                Spacer(minLength: 0)
            }
            .font(CoveTheme.Typography.subheadline)
            .foregroundStyle(CoveTheme.Colors.text2)
            .padding(.leading, chevron + CoveTheme.Space.s1)
            .frame(maxWidth: .infinity, minHeight: CoveTheme.Size.hit, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.coveListRow)
        .accessibilityLabel(Text(verbatim: "\(repo.group.repoName) · \(branch.group.branch)"))
        .accessibilityHint("Shows where it is and starts a session there")
    }
}

/// What a repository's or worktree's sheet is about.
struct PlaceDetails: Identifiable {
    let repo: NavRepo
    let branch: NavBranch?

    var id: String { branch.map { "b:\($0.id)" } ?? "g:\(repo.id)" }
    var isPrimary: Bool { branch?.primary ?? true }
    var title: String {
        let name = branch?.group.branch ?? repo.primaryBranch
        return [repo.group.repoName, name].compactMap { $0 }.joined(separator: " · ")
    }
    var path: String { branch?.path ?? repo.path }
    /// Its running plain terminals, by title: a repository's from every checkout, the others' after their branch.
    var terminals: [(entry: SessionListEntry, label: String)] {
        guard let branch else {
            return repo.terminals.map { entry in
                (
                    entry,
                    entry.branch.isEmpty || entry.branch == repo.primaryBranch
                        ? entry.title : "\(entry.title) · \(entry.branch)"
                )
            }
        }
        return branch.terminals.map { ($0, $0.title) }
    }
}

/// One bottom sheet for a repository or worktree: what and where it is, its path, New Session there and the plain
/// terminals running there (never rows of the list); for a repository also Pin or Unpin and Remove Project
/// (components §1 “Operations”).
struct PlaceSheet: View {
    let place: PlaceDetails
    let online: Bool
    let pinned: Bool
    let removing: Bool
    let newSession: () -> Void
    let openTerminal: (ScopedSessionID) -> Void
    let togglePin: () -> Void
    let remove: () -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                Section {
                    VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
                        Label(
                            place.isPrimary ? String(localized: "Main checkout") : String(localized: "Worktree"),
                            systemImage: place.isPrimary ? "folder" : "arrow.triangle.branch"
                        )
                        .font(CoveTheme.Typography.footnote)
                        .foregroundStyle(CoveTheme.Colors.text3)
                        Text(verbatim: place.title)
                            .font(CoveTheme.Typography.headline)
                            .foregroundStyle(CoveTheme.Colors.text)
                        Text(verbatim: "\(place.repo.domainName) · \(place.repo.deviceName)")
                            .font(CoveTheme.Typography.subheadline)
                            .foregroundStyle(CoveTheme.Colors.text2)
                        if !place.path.isEmpty {
                            Text(verbatim: place.path)
                                .font(CoveTheme.Typography.code)
                                .foregroundStyle(CoveTheme.Colors.text2)
                                .textSelection(.enabled)
                        }
                    }
                    .padding(.vertical, CoveTheme.Space.tight)
                }
                Section {
                    Button("New Session Here", systemImage: "square.and.pencil") {
                        dismiss()
                        newSession()
                    }
                    .disabled(!online)
                    ForEach(place.terminals, id: \.entry.id) { terminal in
                        Button {
                            dismiss()
                            openTerminal(terminal.entry.scopedID)
                        } label: {
                            Label(terminal.label, systemImage: "apple.terminal")
                        }
                    }
                    if place.branch == nil {
                        Button(pinned ? "Unpin" : "Pin Repository", systemImage: pinned ? "pin.slash" : "pin") {
                            dismiss()
                            togglePin()
                        }
                    }
                }
                if place.branch == nil {
                    Section {
                        Button("Remove Project", systemImage: "trash", role: .destructive) {
                            dismiss()
                            remove()
                        }
                        .disabled(!online || place.repo.group.hasOpenSessions || removing)
                    }
                }
            }
            .navigationTitle(place.isPrimary ? String(localized: "Main checkout") : String(localized: "Worktree"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button {
                        dismiss()
                    } label: {
                        Image(systemName: "xmark")
                    }
                    .buttonStyle(.coveCircle)
                    .accessibilityLabel("Close")
                }
            }
        }
        .presentationDetents([.medium, .large])
    }
}

/// Active session row (`design/components.md` §1, §2): one shared deeper indent, agent mark, title, its status
/// mark at the end. Swiping left closes it; there is no long-press menu (a hold reorders).
struct SessionListRow: View {
    let entry: SessionListEntry
    let isSelected: Bool
    let onOpen: () -> Void
    let onClose: () -> Void

    @ScaledMetric(relativeTo: .footnote) private var chevron = CoveTheme.Size.iconSm
    @ScaledMetric(relativeTo: .body) private var markSize = CoveTheme.Size.mark

    /// One step of the list's indent, the width a branch row is pushed in by; sessions sit two steps in.
    private var step: CGFloat { chevron + CoveTheme.Space.s1 }

    var body: some View {
        Button(action: onOpen) {
            HStack(spacing: CoveTheme.Space.s1) {
                AgentMarkView(agentID: entry.agent, state: entry.dotState, size: markSize)
                SessionRowLabel(
                    title: displayTitle, color: titleColor,
                    font: entry.dotState == .unread ? CoveTheme.Typography.bodyMedium : CoveTheme.Typography.body)
                RowStatusMark(state: entry.dotState)
            }
            .padding(.vertical, CoveTheme.Space.tight)
            .padding(.leading, step + step)
            .frame(minHeight: CoveTheme.Size.row)
            .background {
                if isSelected {
                    RoundedRectangle(cornerRadius: CoveTheme.Radius.row)
                        .fill(CoveTheme.Colors.sel)
                        .padding(.vertical, CoveTheme.Space.tight)
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.coveListRow)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(
            String(
                localized:
                    "\(displayTitle), \(entry.agentName), \(CoveCopy.stateLabel(entry.dotState, deviceOffline: entry.deviceOffline))"
            )
        )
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

    private var displayTitle: String {
        entry.title.isEmpty ? entry.agentName : entry.title
    }
}

/// Archived session row inside the collapsible Archive section (`design/components.md` §1, §3): a faded mark and the
/// title, nothing at the end; swiping restores it.
struct ArchivedSessionRow: View {
    let entry: SessionListEntry
    let onOpen: () -> Void
    let onRestore: () -> Void

    @ScaledMetric(relativeTo: .body) private var markSize = CoveTheme.Size.mark

    var body: some View {
        Button(action: onOpen) {
            HStack(spacing: CoveTheme.Space.s1) {
                AgentMarkView(agentID: entry.agent, state: SessionDotState.none, size: markSize)

                SessionRowLabel(
                    title: entry.title.isEmpty ? entry.agentName : entry.title,
                    color: CoveTheme.Colors.text2, font: CoveTheme.Typography.body)
            }
            .padding(.vertical, CoveTheme.Space.tight)
            .padding(.leading, CoveTheme.Space.indent)
            .frame(minHeight: CoveTheme.Size.row)
            .contentShape(Rectangle())
        }
        .buttonStyle(.coveListRow)
        .swipeActions(edge: .trailing, allowsFullSwipe: true) {
            HomeSwipeAction.restore.button(onRestore)
        }
    }
}

/// A session title: one line, two at accessibility sizes.
private struct SessionRowLabel: View {
    let title: String
    let color: Color
    let font: Font
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        Text(verbatim: title)
            .font(font)
            .foregroundStyle(color)
            .lineLimit(typeSize.isAccessibilitySize ? 2 : 1)
            .frame(maxWidth: .infinity, alignment: .leading)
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
