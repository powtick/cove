import CoveKit
import SwiftUI
import UIKit

/// A destructive swipe tells List to delete one row immediately. These actions wait for
/// confirmation or a hub update, which can also change the branch and the archive.
enum HomeSwipeAction: CaseIterable {
    case closeSession, removeProject, restore

    func button(_ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            switch self {
            case .closeSession: Text("Close Session")
            case .removeProject: Text("Remove Project")
            case .restore: Text("Restore")
            }
        }
        .tint(self == .restore ? CoveTheme.Colors.accent : CoveTheme.Colors.err)
    }
}

/// Only the leading button folds. The pencil has a separate, full-size touch target.
struct ProjectHeading<Trailing: View>: View {
    let title: String
    let device: String?
    let expanded: Bool
    let empty: Bool
    let online: Bool
    var lifted = false
    let toggle: () -> Void
    let create: () -> Void
    @ViewBuilder let trailing: () -> Trailing

    @ScaledMetric(relativeTo: .footnote) private var chevronWidth = CoveTheme.Size.iconSm
    @ScaledMetric(relativeTo: .footnote) private var tagHeight = CoveTheme.Size.tag
    @ScaledMetric(relativeTo: .body) private var actionSize = CoveTheme.Size.icon
    @State private var tagLimit: CGFloat = .infinity
    @Environment(\.dynamicTypeSize) private var typeSize
    private var height: CGFloat { lifted ? CoveTheme.Size.group : CoveTheme.Size.hit }

    var body: some View {
        HStack(spacing: typeSize.isAccessibilitySize ? CoveTheme.Space.s1 : 0) {
            Button(action: toggle) {
                HStack(spacing: CoveTheme.Space.s1) {
                    Image(systemName: "chevron.right")
                        .font(CoveTheme.Typography.footnote)
                        .foregroundStyle(CoveTheme.Colors.text3)
                        .frame(width: chevronWidth)
                        .rotationEffect(.degrees(expanded ? 90 : 0))
                        .opacity(empty ? 0 : 1)
                    if device != nil { Image(systemName: "folder") }
                    Text(verbatim: title)
                        .truncationMode(.middle)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    if let device {
                        Text(verbatim: device)
                            .font(CoveTheme.Typography.footnote)
                            .foregroundStyle(lifted ? CoveTheme.Colors.text2 : CoveTheme.Colors.text3)
                            .truncationMode(.middle)
                            .padding(.horizontal, CoveTheme.Space.s1)
                            .frame(minHeight: tagHeight)
                            .background(CoveTheme.Colors.fill, in: RoundedRectangle(cornerRadius: CoveTheme.Radius.tag))
                            .capped(.horizontal, at: tagLimit)
                            .layoutPriority(typeSize.isAccessibilitySize ? 0 : 1)
                            .multilineTextAlignment(.trailing)
                    }
                    trailing()
                }
                .font(device == nil ? CoveTheme.Typography.bodyMedium : CoveTheme.Typography.subheadlineSemibold)
                .foregroundStyle(CoveTheme.Colors.text2)
                .lineLimit(1)
                .frame(maxWidth: .infinity, minHeight: height, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.coveListRow)
            .accessibilityLabel(Text(verbatim: [title, device].compactMap { $0 }.joined(separator: ", ")))
            .accessibilityValue(empty ? "" : expanded ? String(localized: "Expanded") : String(localized: "Collapsed"))
            .accessibilityRemoveTraits(empty ? .isButton : [])
            if online {
                Button(action: create) {
                    Image(systemName: "square.and.pencil")
                        .resizable()
                        .scaledToFit()
                        .frame(width: actionSize, height: actionSize)
                        .frame(minWidth: CoveTheme.Size.hit, minHeight: height)
                        .contentShape(Rectangle())
                }.buttonStyle(.coveListRow).accessibilityLabel("New Session")
            }
        }
        .padding(.vertical, typeSize.isAccessibilitySize ? CoveTheme.Space.tight : 0)
        .onGeometryChange(for: CGFloat.self) {
            $0.size.width * CoveTheme.Size.tagShare
        } action: { width in
            if device != nil { tagLimit = width }
        }
    }
}

struct RepoHeaderRow: View {
    let repo: RepositoryGroup
    let expanded: Bool
    let failure: ProjectFailure?
    let online: Bool
    let toggle: () -> Void
    let create: () -> Void
    let remove: () -> Void
    let removing: Bool
    @State private var details = false
    private var enabled: Bool { online && !repo.hasOpenSessions && !removing }

    var body: some View {
        VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
            ProjectHeading(
                title: repo.repoName, device: repo.deviceName, expanded: expanded,
                empty: repo.branches.isEmpty, online: online, toggle: toggle, create: create
            ) {}
            if let failure {
                Button {
                    details.toggle()
                } label: {
                    HStack {
                        Text(message(failure)).fixedSize(horizontal: false, vertical: true)
                        Text("Details").fixedSize()
                    }.frame(minHeight: CoveTheme.Size.hit)
                }.buttonStyle(.coveListRow).font(CoveTheme.Typography.footnote)
                if details { Text(verbatim: failure.details).font(CoveTheme.Typography.code).textSelection(.enabled) }
            }
        }
        .onChange(of: failure) { _, _ in details = false }
        .errorMotion(failure != nil)
        .contextMenu {
            if online {
                Button("New Session", systemImage: "square.and.pencil", action: create)
                Divider()
            }
            Button("Remove Project", systemImage: "trash", role: .destructive, action: remove).disabled(!enabled)
        }
        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            if enabled { HomeSwipeAction.removeProject.button(remove) }
        }
    }

    private func message(_ error: ProjectFailure) -> String {
        if error.action == .move { return String(localized: "Couldn't move project") }
        return switch error.reason {
        case .openSessions(let count): String(localized: "Couldn't remove project: \(count) sessions still open")
        case .offline: String(localized: "Couldn't remove project: \(repo.deviceName) is offline")
        case .other: String(localized: "Couldn't remove project")
        }
    }
}

struct BranchHeaderRow: View {
    let branch: BranchGroup
    let isExpanded: Bool
    let online: Bool
    let collapsedTimeText: String?
    let onToggle: () -> Void
    let onNewSessionOnBranch: () -> Void
    @ScaledMetric(relativeTo: .body) private var dotSize = CoveTheme.Size.dotSmall

    var body: some View {
        ProjectHeading(
            title: branch.branch, device: nil, expanded: isExpanded, empty: false, online: online,
            toggle: onToggle, create: onNewSessionOnBranch
        ) {
            if !isExpanded {
                if branch.collapsedDotState != .none {
                    StatusDotView(state: branch.collapsedDotState, size: dotSize)
                } else if let collapsedTimeText {
                    Text(collapsedTimeText).font(CoveTheme.Typography.footnote).monospacedDigit()
                        .foregroundStyle(CoveTheme.Colors.text3).fixedSize()
                }
            }
        }
        .contextMenu {
            if online { Button("New Session", systemImage: "square.and.pencil", action: onNewSessionOnBranch) }
        }
    }
}

/// Active session row (`design/components.md` §1, §2): agent mark + corner dot, title or inline rename, short time.
struct SessionListRow: View {
    let entry: SessionListEntry
    let timeText: String
    let isRenaming: Bool
    @Binding var renameDraft: String
    let isSelected: Bool
    let onOpen: () -> Void
    let onStartRename: () -> Void
    let onCommitRename: () -> Void
    let onNewHere: () -> Void
    let online: Bool
    let onClose: () -> Void

    @ScaledMetric(relativeTo: .footnote) private var chevronWidth = CoveTheme.Size.iconSm
    @FocusState private var renameFocused: Bool
    @ScaledMetric(relativeTo: .body) private var markSize = CoveTheme.Size.mark
    @State private var copiedID = false

    var body: some View {
        Group {
            if isRenaming {
                rowContent
            } else {
                Button(action: onOpen) { rowContent }
                    .buttonStyle(.coveListRow)
            }
        }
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
        .contextMenu {
            ForEach(entry.menuActions(online: online), id: \.self) { action in
                switch action {
                case .newHere:
                    Button("New Session Here", systemImage: "square.and.pencil", action: onNewHere)
                case .rename:
                    Button("Rename", systemImage: "pencil", action: onStartRename)
                case .copyID:
                    Button {
                        UIPasteboard.general.string = entry.scopedID.sessionID
                        copiedID = true
                    } label: {
                        Label(copiedID ? "Copied" : "Copy Session ID", systemImage: "doc.on.doc")
                    }
                case .close:
                    Divider()
                    Button(role: .destructive, action: onClose) {
                        Label("Close Session", systemImage: "xmark.circle")
                    }
                }
            }
        }
    }

    /// Inactive and unreachable sessions use the same secondary label as their faded mark.
    var titleColor: Color {
        if entry.archivedAt != nil { return CoveTheme.Colors.text3 }
        return entry.dotState == .offline || entry.dotState == .none ? CoveTheme.Colors.text2 : CoveTheme.Colors.text
    }

    private var rowContent: some View {
        HStack(spacing: CoveTheme.Space.s1) {
            AgentMarkView(
                agentID: entry.agent,
                dotState: entry.dotState,
                size: markSize,
                cutoutBackground: isSelected ? CoveTheme.Colors.sel : CoveTheme.Colors.win
            )

            if isRenaming {
                TextField("", text: $renameDraft)
                    .font(CoveTheme.Typography.body)
                    .foregroundStyle(CoveTheme.Colors.text)
                    .focused($renameFocused)
                    .submitLabel(.done)
                    .accessibilityLabel("Rename")
                    .onSubmit(onCommitRename)
                    .onAppear { renameFocused = true }
                    .onChange(of: renameFocused) { _, focused in
                        if !focused && isRenaming {
                            onCommitRename()
                        }
                    }
            } else {
                SessionRowLabel(
                    title: displayTitle, time: timeText, color: titleColor,
                    font: entry.dotState == .unread ? CoveTheme.Typography.bodyMedium : CoveTheme.Typography.body)
            }
        }
        .padding(.vertical, CoveTheme.Space.tight)
        .padding(.leading, chevronWidth + CoveTheme.Space.s1)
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

    private var displayTitle: String {
        entry.title.isEmpty ? entry.agentName : entry.title
    }
}

/// Archived session row inside the collapsible Archive section (`design/components.md` §1, §3).
struct ArchivedSessionRow: View {
    let entry: SessionListEntry
    let timeText: String
    let onOpen: () -> Void
    let onRestore: () -> Void

    @ScaledMetric(relativeTo: .body) private var markSize = CoveTheme.Size.mark
    @State private var copiedID = false

    var body: some View {
        Button(action: onOpen) {
            HStack(spacing: CoveTheme.Space.s1) {
                AgentMarkView(
                    agentID: entry.agent,
                    dotState: .none,
                    size: markSize,
                    cutoutBackground: CoveTheme.Colors.win
                )

                SessionRowLabel(
                    title: entry.title.isEmpty ? entry.agentName : entry.title, time: timeText,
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
        .contextMenu {
            Button(action: onRestore) {
                Label("Restore", systemImage: "arrow.uturn.backward")
            }
            Button {
                UIPasteboard.general.string = entry.scopedID.sessionID
                copiedID = true
            } label: {
                Label(copiedID ? "Copied" : "Copy Session ID", systemImage: "doc.on.doc")
            }
        }
    }
}

/// At accessibility sizes the time gets its own line, leaving up to two for the title.
private struct SessionRowLabel: View {
    let title: String
    let time: String
    let color: Color
    let font: Font
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let stacked = typeSize.isAccessibilitySize
        let layout =
            stacked
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: CoveTheme.Space.tight))
            : AnyLayout(HStackLayout(spacing: CoveTheme.Space.s1))
        layout {
            Text(verbatim: title)
                .font(font)
                .foregroundStyle(color)
                .lineLimit(stacked ? 2 : 1)
                .frame(maxWidth: .infinity, alignment: .leading)
            Text(verbatim: time)
                .font(CoveTheme.Typography.footnote)
                .monospacedDigit()
                .foregroundStyle(CoveTheme.Colors.text3)
                .fixedSize()
        }
    }
}
