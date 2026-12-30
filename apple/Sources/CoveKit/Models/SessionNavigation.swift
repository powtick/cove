import Foundation

public struct NavBranch: Identifiable, Hashable, Sendable {
    public var id: String { group.id }
    public let group: BranchGroup
    /// The primary checkout: merged into its repository's row while it leads.
    public let primary: Bool
    public let path: String
    public let sessions: [SessionListEntry]

    func with(_ sessions: [SessionListEntry]) -> NavBranch {
        NavBranch(group: group, primary: primary, path: path, sessions: sessions)
    }
}

public struct NavRepo: Identifiable, Hashable, Sendable {
    public var id: String { group.id }
    public let group: RepositoryGroup
    public let domainName: String
    public let deviceName: String
    /// The branch its primary checkout is on now; nil for a plain folder or before its checkouts are known.
    public let primaryBranch: String?
    public let path: String
    public let branches: [NavBranch]
    public let pinned: Bool

    /// A home can still arrive through the sessions, even when absent from the project list.
    fileprivate var isTopicHome: Bool { branches.first?.sessions.first?.isTopicHome == true }

    /// Every session inside, in order.
    public var sessions: [SessionListEntry] { branches.flatMap(\.sessions) }

    func with(_ branches: [NavBranch]) -> NavRepo {
        NavRepo(
            group: group, domainName: domainName, deviceName: deviceName, primaryBranch: primaryBranch, path: path,
            branches: branches, pinned: pinned)
    }

    /// This repository as a search shows it: whole when its name or place matches, else only matching sessions.
    func matching(_ needle: String) -> NavRepo? {
        guard !needle.isEmpty else { return self }
        if [group.repoName, domainName, deviceName].contains(where: { $0.localizedCaseInsensitiveContains(needle) }) {
            return self
        }
        let branches = branches.compactMap { branch -> NavBranch? in
            if branch.group.branch.localizedCaseInsensitiveContains(needle) { return branch }
            let sessions = branch.sessions.filter { $0.matches(query: needle) }
            return sessions.isEmpty ? nil : branch.with(sessions)
        }
        return branches.isEmpty ? nil : with(branches)
    }
}

public struct NavDevice: Identifiable, Hashable, Sendable {
    /// Domain-qualified: `<domain>::<device>`.
    public let id: String
    public let domainID: String
    public let domainName: String
    public let deviceID: String
    public let name: String
    public let hardware: Hardware
    public let online: Bool
    public let repos: [NavRepo]
    /// Every repository id under it in this layout's order, pinned ones included.
    public let order: [String]

    fileprivate func with(_ repos: [NavRepo]) -> NavDevice {
        NavDevice(
            id: id, domainID: domainID, domainName: domainName, deviceID: deviceID, name: name, hardware: hardware,
            online: online, repos: repos, order: order)
    }
}

/// A session where it works.
public struct PlacedSession: Hashable, Sendable {
    public let entry: SessionListEntry
    public let branch: NavBranch
    public let repo: NavRepo
}

/// A repository the list can be narrowed to. `call`: the most urgent session in it that waits for the user or failed,
/// in a topic or not.
public struct RepoChoice: Identifiable, Hashable, Sendable {
    public let id: String
    public let name: String
    public let device: NavDevice
    public let busy: Bool
    public let call: SessionListEntry?
}

/// The session list across every shown domain (design/components.md §1): Pinned, then each device's repositories,
/// worktrees and sessions, the ones another session sent out under that one, the ones in topics apart; then the
/// archive. The same rules as the desktop's `design/fixtures/navigation.js`.
public struct SessionNavigation: Sendable {
    public let pinned: [NavRepo]
    public let devices: [NavDevice]
    public let archived: [SessionListEntry]
    /// Every device in this client's order, those hidden by the domain filter or because their repositories are all
    /// pinned included, so a move among the others keeps their slots.
    public let order: [String]
    /// The sessions listed under the one that sent them out.
    public let sent: [ScopedSessionID: [PlacedSession]]
    /// The ones in topics, by topic.
    public let topics: [(place: PlacedSession, topic: TopicEntry)]
    /// The repository the list is narrowed to, wherever it is (pinned or not).
    public let only: (repo: NavRepo, device: NavDevice)?
    /// The repositories it can be narrowed to, by device in this client's order, the ones with sessions first.
    public let choices: [RepoChoice]

    /// `only`: a repository's id; searching ignores it, and has a session where it works whoever sent it out and
    /// whatever topic it is in. `every`: the sources before the domain filter, whose hidden devices keep their slots.
    public static func build(
        sources: [NavigationSource], tree: MergedSessionTree, layout: NavigationLayout, query: String = "",
        only: String? = nil, every: [NavigationSource]? = nil
    ) -> SessionNavigation {
        let needle = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let searching = !needle.isEmpty
        let pinnedIDs = Set(layout.pins)
        let all = wholeDevices(sources, tree: tree, layout: layout)
        let whole = Dictionary(
            all.flatMap(\.repos).map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let projects = whole.filter { !$0.value.isTopicHome }
        let devices = all.map { device in device.with(device.repos.filter { !$0.isTopicHome }) }
        let picked = searching ? nil : only.flatMap { projects[$0] }
        // In the hubs' order, whatever this client's: what a session sent out is listed in it.
        let hubOrder = tree.repositories.compactMap { whole[$0.id] }
        let separate = searching ? hubOrder.compactMap { $0.isTopicHome ? $0.matching(needle) : nil } : hubOrder
        let apart = Apart(separate, topics: sources.flatMap(\.topics), picked: picked)
        func listed(_ repo: NavRepo) -> NavRepo? {
            if searching { return repo.matching(needle) }
            return repo.with(
                repo.branches.compactMap { branch in
                    let sessions = branch.sessions.filter { !apart.ids.contains($0.scopedID) }
                    return sessions.isEmpty ? nil : branch.with(sessions)
                })
        }
        let shown = devices.compactMap { device -> NavDevice? in
            let own = device.repos.filter { !pinnedIDs.contains($0.id) }.compactMap(listed)
            // A device with every repository pinned leaves; searching keeps only devices with matches.
            return own.isEmpty && (searching || !device.order.isEmpty) ? nil : device.with(own)
        }
        let archived = tree.archived.filter { entry in
            if let picked { return entry.repositoryID == picked.id }
            // An archived session is found by its domain's name too, as its repository is when listed.
            return !searching || entry.matches(query: needle)
                || sources.first { $0.id == entry.scopedID.domainID }?.name.localizedCaseInsensitiveContains(needle)
                    == true
        }
        return SessionNavigation(
            pinned: layout.pins.compactMap { projects[$0] }.compactMap(listed), devices: shown, archived: archived,
            order: every.map { deviceOrder($0, layout: layout) } ?? devices.map(\.id),
            sent: apart.sent, topics: apart.topics,
            only: picked.flatMap { repo in
                listed(repo).flatMap { listed in
                    devices.first { $0.order.contains(repo.id) }.map { (listed, $0) }
                }
            },
            choices: choices(devices))
    }

    /// Every device with all it has, in this client's order.
    private static func wholeDevices(
        _ sources: [NavigationSource], tree: MergedSessionTree, layout: NavigationLayout
    ) -> [NavDevice] {
        let groups = Dictionary(tree.repositories.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        // An agent can have changed directories before starting. Resolve the shared terminal across the
        // whole tree before filtering by place or search, ignoring ended sessions still open on screen.
        let shared = Set(
            tree.repositories.lazy.flatMap(\.branches).flatMap(\.sessions).compactMap {
                $0.archivedAt == nil ? $0.shellSession : nil
            })
        let pinnedIDs = Set(layout.pins)
        let natural = layout.ordered(.domains, sources, id: \.id).flatMap { source -> [NavDevice] in
            // Sessions whose project the hub no longer lists (or hasn't sent yet) keep their repository, after the
            // listed ones, and their device too.
            let listed = Set(source.projects.map(\.header.id))
            let loose = tree.repositories.filter { $0.domainID == source.id && !listed.contains($0.id) }
            let known = Set(source.devices.map(\.id))
            var unnamed: [String: String] = [:]
            for group in loose where !known.contains(group.deviceID) { unnamed[group.deviceID] = group.deviceName }
            let extra = unnamed.sorted { $0.key < $1.key }.map { id, name in
                NavigationSource.DeviceInfo(
                    id: id, name: name, hardware: Hardware(name: name, platform: "", model: nil), online: false)
            }
            let devices = (source.devices + extra).map { device -> NavDevice in
                let key = "\(source.id)::\(device.id)"
                let projects =
                    source.projects.filter { $0.header.deviceID == device.id }
                    + loose.filter { $0.deviceID == device.id }.map {
                        NavigationSource.ProjectInfo(
                            header: $0, primaryWorktreeID: nil, primaryBranch: nil, path: "", worktreePaths: [:])
                    }
                let repos = projects.map { project in
                    repo(
                        project, group: groups[project.header.id] ?? project.header,
                        place: (source.name, device.name), layout: layout,
                        pinned: pinnedIDs.contains(project.header.id), shared: shared
                    )
                }
                let ordered = layout.ordered(.repos(key), repos, id: \.id)
                return NavDevice(
                    id: key, domainID: source.id, domainName: source.name, deviceID: device.id, name: device.name,
                    hardware: device.hardware, online: device.online, repos: ordered,
                    order: ordered.filter { !$0.isTopicHome }.map(\.id))
            }
            return layout.ordered(.devices(of: source.id), devices, id: \.id)
        }
        return layout.ordered(.devices, natural, id: \.id)
    }

    /// The devices' order alone, for the ones the domain filter hides.
    private static func deviceOrder(_ sources: [NavigationSource], layout: NavigationLayout) -> [String] {
        let natural = layout.ordered(.domains, sources, id: \.id).flatMap { source in
            layout.ordered(.devices(of: source.id), source.devices.map { "\(source.id)::\($0.id)" }, id: \.self)
        }
        return layout.ordered(.devices, natural, id: \.self)
    }

    private static func choices(_ devices: [NavDevice]) -> [RepoChoice] {
        devices.flatMap { device in
            let all = device.repos.map { repo in
                RepoChoice(
                    id: repo.id, name: repo.group.repoName, device: device, busy: !repo.sessions.isEmpty,
                    call: NavigationRow.call(repo.sessions))
            }
            return all.filter(\.busy) + all.filter { !$0.busy }
        }
    }

    private static func repo(
        _ project: NavigationSource.ProjectInfo, group: RepositoryGroup, place: (domain: String, device: String),
        layout: NavigationLayout, pinned: Bool, shared: Set<ScopedSessionID>
    ) -> NavRepo {
        let branches = group.branches.compactMap { branch -> NavBranch? in
            let sessions = branch.sessions.filter { $0.hasChat || !shared.contains($0.scopedID) }
            guard !sessions.isEmpty else { return nil }
            let primary = project.primaryWorktreeID != nil && branch.worktreeID == project.primaryWorktreeID
            return NavBranch(
                group: branch, primary: primary,
                path: branch.worktreeID.flatMap { project.worktreePaths[$0] } ?? project.path,
                sessions: layout.ordered(.sessions(branch.id), sessions, id: \.scopedID.storageKey))
        }
        // The primary checkout leads by default, then the others in opening order.
        let leading = branches.filter(\.primary) + branches.filter { !$0.primary }
        return NavRepo(
            group: group, domainName: place.domain, deviceName: place.device, primaryBranch: project.primaryBranch,
            path: project.path, branches: layout.ordered(.branches(group.id), leading, id: \.id), pinned: pinned)
    }
}

/// The sessions that are not listed where they work: the ones another session sent out, and the ones in topics.
private struct Apart {
    var sent: [ScopedSessionID: [PlacedSession]] = [:]
    var topics: [(place: PlacedSession, topic: TopicEntry)] = []
    var ids = Set<ScopedSessionID>()

    init(_ repos: [NavRepo], topics known: [TopicEntry], picked: NavRepo?) {
        let topic = Dictionary(known.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let rank = Dictionary(known.enumerated().map { ($1.id, $0) }, uniquingKeysWith: { first, _ in first })
        // Under a session only while that one has a row of its own or under another.
        let own = (picked.map { [$0] } ?? repos).flatMap(\.sessions).filter { $0.topic.flatMap { topic[$0] } == nil }
        let listed = Dictionary(own.map { ($0.scopedID, $0) }, uniquingKeysWith: { first, _ in first })
        for repo in repos {
            for branch in repo.branches {
                for entry in branch.sessions {
                    let place = PlacedSession(entry: entry, branch: branch, repo: repo)
                    if let topic = entry.topic.flatMap({ topic[$0] }) {
                        ids.insert(entry.scopedID)
                        if picked == nil || picked?.id == repo.id { topics.append((place, topic)) }
                    } else if let sender = Self.sender(of: entry, in: listed) {
                        ids.insert(entry.scopedID)
                        sent[sender, default: []].append(place)
                    }
                }
            }
        }
        topics.sort { a, b in
            let (left, right) = (rank[a.topic.id] ?? 0, rank[b.topic.id] ?? 0)
            if left != right { return left < right }
            return SessionStatusRules.compareTimestamps(a.place.entry.openedAt, b.place.entry.openedAt) < 0
        }
    }

    /// The listed session that sent it out. Two that sent each other out are under neither.
    private static func sender(
        of entry: SessionListEntry, in listed: [ScopedSessionID: SessionListEntry]
    ) -> ScopedSessionID? {
        guard let sender = entry.sender.flatMap({ listed[$0] }) else { return nil }
        var seen: Set<ScopedSessionID> = [entry.scopedID]
        var at: SessionListEntry? = sender
        while let next = at {
            guard seen.insert(next.scopedID).inserted else { return nil }
            at = next.sender.flatMap { listed[$0] }
        }
        return sender.scopedID
    }
}

extension SessionNavigation {
    /// The rows a session is under, all to be open when it is opened: its worktree, repository and device (or Pinned),
    /// the sessions that sent it out, or the ones in topics. Nil when it is not in the list.
    public func rowsAbove(_ id: ScopedSessionID) -> [String]? {
        if topics.contains(where: { $0.place.entry.scopedID == id }) { return ["topics"] }
        var above: [String] = []
        var at = id
        while let sender = sent.first(where: { $0.value.contains { $0.entry.scopedID == at } })?.key {
            let key = "s:\(sender.storageKey)"
            if above.contains(key) { break }
            above.append(key)
            at = sender
        }
        func inside(_ repos: [NavRepo]) -> [String]? {
            for repo in repos {
                for branch in repo.branches where branch.sessions.contains(where: { $0.scopedID == at }) {
                    return ["b:\(branch.id)", "g:\(repo.id)"]
                }
            }
            return nil
        }
        if let keys = inside(pinned) { return above + keys + ["pins"] }
        for device in devices {
            if let keys = inside(device.repos) { return above + keys + ["n:\(device.id)"] }
        }
        return nil
    }

    /// The folds with the rows above a session unfolded, so one opened from a notification, mail, creation or search
    /// is in view; `revealed` once it was found.
    public func revealing(_ id: ScopedSessionID?, in expanded: [String: Bool]) -> (
        values: [String: Bool], revealed: Bool
    ) {
        guard let above = id.flatMap(rowsAbove) else { return (expanded, false) }
        return (expanded.merging(above.map { ($0, true) }, uniquingKeysWith: { $1 }), true)
    }
}
