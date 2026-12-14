import CoveKit
import SwiftUI
import UniformTypeIdentifiers

/// System drag supplies the lifted row, context menu handoff and edge autoscroll. Preview only
/// reorders the flat list by whole project; only a drop inside this device commits a move.
@MainActor @Observable
final class ProjectReorder {
    var preview: [String] = []
    var original: [RepositoryGroup] = []
    var source: RepositoryGroup?
    var actions = ProjectActions()
    var candidate: ProjectMove?
    var session: UUID?

    func position(_ move: ProjectMove?, reduced: Bool) {
        candidate = move
        // motion: Drag-reordering projects (iPhone home)
        withAnimation(reduced ? nil : .easeOut(duration: CoveTheme.Motion.fast)) {
            preview = move?.order ?? []
        }
    }

    func end(_ move: ProjectMove?, coordinator: AppCoordinator, reduced: Bool) {
        source = nil
        original = []
        session = nil
        guard let move else {
            position(nil, reduced: reduced)
            return
        }
        position(move, reduced: reduced)
        let id = move.source.id
        actions.failures[id] = nil
        Task {
            if let failure = await coordinator.moveProject(move) {
                actions.failures[id] = failure
                if candidate == move { position(nil, reduced: reduced) }
            }
        }
    }
}

/// A drag may be cancelled without any drop delegate receiving performDrop.
// onEnd is set before the provider escapes. Deinit only forwards the immutable callback to MainActor.
private final class ProjectProvider: NSItemProvider, @unchecked Sendable {
    var onEnd: (@MainActor @Sendable () -> Void)?
    deinit {
        if let onEnd { Task { @MainActor in onEnd() } }
    }
}

struct ProjectDragIndex {
    private struct Key: Hashable {
        let domain: String
        let device: String
        let workspace: String
    }

    let repos: [RepositoryGroup]
    private let indices: [Key: Int]

    init(rows: [HomeListRow]) {
        repos = rows.compactMap {
            if case .repo(let repo, _) = $0 { return repo }
            return nil
        }
        indices = Dictionary(
            repos.enumerated().map { offset, repo in
                (Key(domain: repo.domainID, device: repo.deviceID, workspace: repo.workspaceID), offset)
            }, uniquingKeysWith: { first, _ in first })
    }

    func target(for row: HomeListRow) -> RepositoryGroup? {
        let key: Key
        switch row {
        case .repo(let repo, _): return repo
        case .branch(let branch, _, _):
            key = Key(domain: branch.domainID, device: branch.deviceID, workspace: branch.workspaceID)
        case .session(let session, _):
            key = Key(domain: session.scopedID.domainID, device: session.deviceID, workspace: session.workspaceID)
        default: return nil
        }
        return indices[key].map { repos[$0] }
    }

    func step(_ source: RepositoryGroup, _ delta: Int) -> ProjectMove? {
        let key = Key(domain: source.domainID, device: source.deviceID, workspace: source.workspaceID)
        guard let index = indices[key], repos.indices.contains(index + delta) else { return nil }
        return ProjectMove(repos: repos, source: source, target: repos[index + delta])
    }
}

struct ProjectDrag: ViewModifier {
    let row: HomeListRow
    let index: ProjectDragIndex
    let coordinator: AppCoordinator
    let reorder: ProjectReorder
    let filtered: Bool
    @Environment(\.accessibilityReduceMotion) private var reduced

    @ViewBuilder func body(content: Content) -> some View {
        if !filtered, let repo = index.target(for: row) {
            let drop = ProjectDrop(
                repo: repo, displayed: index.repos, reorder: reorder, coordinator: coordinator, reduced: reduced)
            if case .repo(_, let open) = row,
                coordinator.deviceAvailable(domainID: repo.domainID, deviceID: repo.deviceID)
            {
                content
                    .onDrag {
                        begin(repo)
                    } preview: {
                        ProjectHeading(
                            title: repo.repoName, device: repo.deviceName, expanded: open,
                            empty: repo.branches.isEmpty, online: true, lifted: true, toggle: {}, create: {}
                        ) {}
                        .padding(.leading, CoveTheme.Space.s2)
                        .padding(.trailing, CoveTheme.Space.s1)
                        .background(CoveTheme.Colors.fill2)
                    }
                    .opacity(reorder.source?.id == repo.id ? 0 : 1)
                    .onDrop(of: [.plainText], delegate: drop)
                    .accessibilityActions {
                        if let up = index.step(repo, -1) {
                            Button("Move Up") { reorder.end(up, coordinator: coordinator, reduced: reduced) }
                        }
                        if let down = index.step(repo, 1) {
                            Button("Move Down") { reorder.end(down, coordinator: coordinator, reduced: reduced) }
                        }
                    }
            } else {
                content.onDrop(of: [.plainText], delegate: drop)
            }
        } else {
            content
        }
    }

    private func begin(_ repo: RepositoryGroup) -> NSItemProvider {
        let session = UUID()
        reorder.session = session
        reorder.original = index.repos
        reorder.candidate = nil
        reorder.source = repo
        let provider = ProjectProvider()
        provider.registerObject(session.uuidString as NSString, visibility: .ownProcess)
        provider.onEnd = {
            if reorder.session == session { reorder.end(nil, coordinator: coordinator, reduced: reduced) }
        }
        return provider
    }
}

@MainActor
private struct ProjectDrop: DropDelegate {
    let repo: RepositoryGroup
    let displayed: [RepositoryGroup]
    let reorder: ProjectReorder
    let coordinator: AppCoordinator
    let reduced: Bool

    func validateDrop(info: DropInfo) -> Bool { reorder.source != nil }
    func dropEntered(info: DropInfo) {
        guard let source = reorder.source else { return }
        let move = ProjectMove.hover(
            original: reorder.original, preview: reorder.candidate, source: source, hovered: repo,
            displayed: displayed)
        guard move != reorder.candidate else { return }
        reorder.position(move, reduced: reduced)
    }

    func dropUpdated(info: DropInfo) -> DropProposal? {
        DropProposal(operation: reorder.source?.onSameDevice(as: repo) == true ? .move : .cancel)
    }

    func performDrop(info: DropInfo) -> Bool {
        let valid =
            reorder.source?.onSameDevice(as: repo) == true
            && coordinator.deviceAvailable(domainID: repo.domainID, deviceID: repo.deviceID)
        reorder.end(valid ? reorder.candidate : nil, coordinator: coordinator, reduced: reduced)
        return valid
    }
}
