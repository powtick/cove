import Foundation

/// A device row's hardware mark (design/tokens/marks.js `HARDWARE_MARKS`).
public enum Hardware: String, Sendable {
    case laptop, mini, studio, server, desktop

    /// From the reported model, else the words in the name, else the platform: Linux is a server.
    public init(name: String, platform: String, model: String?) {
        if platform == "linux" {
            self = .server
            return
        }
        let words = "\(model ?? "") \(name)".lowercased().filter { $0.isLetter || $0.isNumber }
        if words.contains("macbook") || ["laptop", "notebook", "thinkpad"].contains(where: words.contains) {
            self = .laptop
        } else if words.contains("macmini") {
            self = .mini
        } else if words.contains("macstudio") {
            self = .studio
        } else {
            self = .desktop
        }
    }
}

/// What the list knows about one joined domain, read from its model.
public struct NavigationSource: Sendable {
    public struct DeviceInfo: Sendable {
        public let id: String
        public let name: String
        public let hardware: Hardware
        public let online: Bool
        public init(id: String, name: String, hardware: Hardware, online: Bool) {
            self.id = id
            self.name = name
            self.hardware = hardware
            self.online = online
        }
    }

    /// A project in the hub's order: its primary checkout's id, branch and path, and its folder.
    public struct ProjectInfo: Sendable {
        public let header: RepositoryGroup
        public let primaryWorktreeID: String?
        public let primaryBranch: String?
        public let path: String
        public let worktreePaths: [String: String]
        public init(
            header: RepositoryGroup, primaryWorktreeID: String?, primaryBranch: String?, path: String,
            worktreePaths: [String: String]
        ) {
            self.header = header
            self.primaryWorktreeID = primaryWorktreeID
            self.primaryBranch = primaryBranch
            self.path = path
            self.worktreePaths = worktreePaths
        }
    }

    public let id: String
    public let name: String
    public let devices: [DeviceInfo]
    public let projects: [ProjectInfo]

    public init(id: String, name: String, devices: [DeviceInfo], projects: [ProjectInfo]) {
        self.id = id
        self.name = name
        self.devices = devices
        self.projects = projects
    }
}

public struct NavBranch: Identifiable, Hashable, Sendable {
    public var id: String { group.id }
    public let group: BranchGroup
    /// The primary checkout: merged into its repository's row while it leads.
    public let primary: Bool
    public let path: String
    /// Its conversations, the rows under it.
    public let sessions: [SessionListEntry]
    /// Its plain terminals, never rows: its sheet opens them.
    public let terminals: [SessionListEntry]

    /// A folded worktree's end: its lead session's state.
    public var lead: SessionDotState { NavigationRow.lead(sessions) }
}

public struct NavRepo: Identifiable, Hashable, Sendable {
    public var id: String { group.id }
    public let group: RepositoryGroup
    public let domainName: String
    public let deviceName: String
    /// The branch its primary checkout is on now; nil for a plain folder or before its checkouts are known.
    public let primaryBranch: String?
    public let path: String
    /// Its checkouts with conversations (and those with nothing open yet).
    public let branches: [NavBranch]
    public let pinned: Bool
    /// The plain terminals running in any of its checkouts, oldest first.
    public let terminals: [SessionListEntry]
}

public struct NavDevice: Identifiable, Hashable, Sendable {
    /// Domain-qualified: `<domain>::<device>`.
    public let id: String
    public let domainID: String
    public let deviceID: String
    public let name: String
    public let hardware: Hardware
    public let online: Bool
    public let repos: [NavRepo]
    /// Every repository id under it in this layout's order, pinned ones included.
    public let order: [String]
}

public struct NavDomain: Identifiable, Hashable, Sendable {
    public let id: String
    public let name: String
    public let devices: [NavDevice]
    /// Every device in this client's order, those hidden while their repositories are all pinned included.
    public let order: [String]
}

/// The session list across every joined domain (design/components.md §1): Pinned, then each domain's devices,
/// repositories, worktrees and sessions, then the archive.
public struct SessionNavigation: Hashable, Sendable {
    public let pinned: [NavRepo]
    public let domains: [NavDomain]
    public let archived: [SessionListEntry]
    /// Every domain in this client's order, those with nothing to list included.
    public let order: [String]

    public static func build(
        sources: [NavigationSource], tree: MergedSessionTree, layout: NavigationLayout, query: String = ""
    ) -> SessionNavigation {
        let needle = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let groups = Dictionary(tree.repositories.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let pinnedIDs = Set(layout.pins)
        var everyRepo: [String: NavRepo] = [:]
        let domains = sources.map { source -> NavDomain in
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
                        place: (source.name, device.name), layout: layout, pinned: pinnedIDs.contains(project.header.id)
                    )
                }
                let ordered = layout.ordered(.repos(key), repos, id: \.id)
                for repo in ordered { everyRepo[repo.id] = repo }
                let matching = ordered.compactMap { $0.matching(needle, place: [source.name, device.name]) }
                return NavDevice(
                    id: key, domainID: source.id, deviceID: device.id, name: device.name, hardware: device.hardware,
                    online: device.online, repos: matching.filter { !$0.pinned }, order: ordered.map(\.id))
            }
            let shown = devices.filter { device in
                // A device with every repository pinned leaves; searching keeps only devices with matches.
                needle.isEmpty
                    ? device.repos.count > 0 || !device.order.contains(where: pinnedIDs.contains)
                    : !device.repos.isEmpty
            }
            return NavDomain(
                id: source.id, name: source.name, devices: layout.ordered(.devices(source.id), shown, id: \.id),
                order: layout.ordered(.devices(source.id), devices, id: \.id).map(\.id))
        }
        let pinned = layout.pins.compactMap { everyRepo[$0] }.compactMap { repo in
            repo.matching(needle, place: [repo.domainName, repo.deviceName])
        }
        let closed = tree.archived.filter(\.hasChat)
        // An archived conversation is found by its domain's name too, as its repository is when listed.
        let domainNames = Dictionary(sources.map { ($0.id, $0.name) }, uniquingKeysWith: { first, _ in first })
        let archived =
            needle.isEmpty
            ? closed
            : closed.filter {
                $0.matches(query: needle)
                    || domainNames[$0.scopedID.domainID]?.localizedCaseInsensitiveContains(needle) == true
            }
        let ordered = layout.ordered(.domains, domains, id: \.id)
        return SessionNavigation(
            pinned: pinned, domains: ordered.filter { !$0.devices.isEmpty }, archived: archived,
            order: ordered.map(\.id))
    }

    /// The folds with the rows above a session unfolded (Pinned or its domain and device, its repository, and its
    /// worktree when headed), so a session opened from a notification, mail, creation or search is in view; `revealed`
    /// once it was found.
    public func revealing(_ id: ScopedSessionID?, in expanded: [String: Bool]) -> (
        values: [String: Bool], revealed: Bool
    ) {
        guard let id else { return (expanded, false) }
        func holds(_ repo: NavRepo) -> Bool { repo.sessions.contains { $0.scopedID == id } }
        func unfoldBranch(in repo: NavRepo, values: inout [String: Bool]) {
            for (index, branch) in repo.branches.enumerated()
            where branch.sessions.contains(where: { $0.scopedID == id }) {
                if NavigationRow.isHeaded(branch, at: index) { values["b:\(branch.id)"] = true }
                return
            }
        }
        var values = expanded
        if let repo = pinned.first(where: holds) {
            values["pins"] = true
            values["g:\(repo.id)"] = true
            unfoldBranch(in: repo, values: &values)
            return (values, true)
        }
        for domain in domains {
            for device in domain.devices {
                guard let repo = device.repos.first(where: holds) else { continue }
                values["d:\(domain.id)"] = true
                values["n:\(device.id)"] = true
                values["g:\(repo.id)"] = true
                unfoldBranch(in: repo, values: &values)
                return (values, true)
            }
        }
        return (expanded, false)
    }

    private static func repo(
        _ project: NavigationSource.ProjectInfo, group: RepositoryGroup, place: (domain: String, device: String),
        layout: NavigationLayout, pinned: Bool
    ) -> NavRepo {
        let branches = group.branches.map { branch in
            let primary = project.primaryWorktreeID != nil && branch.worktreeID == project.primaryWorktreeID
            return NavBranch(
                group: branch, primary: primary,
                path: branch.worktreeID.flatMap { project.worktreePaths[$0] } ?? project.path,
                sessions: layout.ordered(
                    .sessions(branch.id), branch.sessions.filter(\.hasChat), id: \.scopedID.storageKey),
                terminals: branch.sessions.filter { !$0.hasChat })
        }
        // A checkout with nothing but terminals has no row; the primary checkout leads by default, the others as they
        // came (earliest session first).
        let listed = branches.filter { !$0.sessions.isEmpty || $0.terminals.isEmpty }
        let leading = listed.filter(\.primary) + listed.filter { !$0.primary }
        return NavRepo(
            group: group, domainName: place.domain, deviceName: place.device, primaryBranch: project.primaryBranch,
            path: project.path, branches: layout.ordered(.branches(group.id), leading, id: \.id), pinned: pinned,
            terminals: branches.flatMap(\.terminals).sorted { $0.openedAt < $1.openedAt })
    }
}

extension NavRepo {
    /// This repository as a search shows it: whole when its name or place matches, else only matching sessions.
    func matching(_ needle: String, place: [String]) -> NavRepo? {
        guard !needle.isEmpty else { return self }
        if ([group.repoName] + place).contains(where: { $0.localizedCaseInsensitiveContains(needle) }) { return self }
        let branches = self.branches.compactMap { branch -> NavBranch? in
            let named = branch.group.branch.localizedCaseInsensitiveContains(needle)
            let sessions = named ? branch.sessions : branch.sessions.filter { $0.matches(query: needle) }
            return sessions.isEmpty
                ? nil
                : NavBranch(
                    group: branch.group, primary: branch.primary, path: branch.path, sessions: sessions,
                    terminals: branch.terminals)
        }
        guard !branches.isEmpty else { return nil }
        return NavRepo(
            group: group, domainName: domainName, deviceName: deviceName, primaryBranch: primaryBranch, path: path,
            branches: branches, pinned: pinned, terminals: terminals)
    }

    /// Every session inside, in order.
    public var sessions: [SessionListEntry] { branches.flatMap(\.sessions) }

    /// A folded repository's end: its lead session's state.
    public var lead: SessionDotState { NavigationRow.lead(sessions) }
}

/// One row of the list. Keys: `pins`, `d:<domain>`, `n:<device>`, `g:<repo>`, `b:<branch>`, `s:<session>`,
/// `archive`, `a:<session>`.
public enum NavigationRow: Identifiable, Hashable, Sendable {
    case pins(expanded: Bool, lead: SessionDotState)
    case domain(NavDomain, expanded: Bool, lead: SessionDotState)
    case device(NavDevice, expanded: Bool, lead: SessionDotState)
    case repo(NavRepo, expanded: Bool, underPins: Bool)
    case branch(NavBranch, repo: NavRepo, expanded: Bool)
    /// `headed`: under its own worktree row; otherwise right under the repository's row.
    case session(SessionListEntry, branch: NavBranch, repo: NavRepo, headed: Bool)
    case archive(count: Int, open: Bool)
    case archived(SessionListEntry)

    public var id: String {
        switch self {
        case .pins: "pins"
        case .domain(let domain, _, _): "d:\(domain.id)"
        case .device(let device, _, _): "n:\(device.id)"
        case .repo(let repo, _, _): "g:\(repo.id)"
        case .branch(let branch, _, _): "b:\(branch.id)"
        case .session(let entry, _, _, _): "s:\(entry.scopedID.storageKey)"
        case .archive: "archive"
        case .archived(let entry): "a:\(entry.scopedID.storageKey)"
        }
    }

    /// Depth in the tree: domain and Pinned 1, device 2, repository 3 (2 under Pinned), worktree 4, session one under
    /// its parent row.
    public var level: Int {
        switch self {
        case .pins, .domain, .archive: 1
        case .device, .archived: 2
        case .repo(_, _, let underPins): underPins ? 2 : 3
        case .branch(_, let repo, _): repo.pinned ? 3 : 4
        case .session(_, _, let repo, let headed): (repo.pinned ? 3 : 4) + (headed ? 1 : 0)
        }
    }

    public var sessionID: ScopedSessionID? {
        switch self {
        case .session(let entry, _, _, _), .archived(let entry): entry.scopedID
        default: nil
        }
    }

    /// Whether a checkout has its own worktree row: extra worktrees always do, and the primary checkout does once moved
    /// below another worktree.
    static func isHeaded(_ branch: NavBranch, at index: Int) -> Bool {
        !branch.group.branch.isEmpty && !(branch.primary && index == 0)
    }

    /// The rows shown under the folds: a missing key is expanded; searching expands everything.
    public static func rows(_ nav: SessionNavigation, expanded: [String: Bool], archiveOpen: Bool, searching: Bool)
        -> [NavigationRow]
    {
        var rows: [NavigationRow] = []
        func open(_ key: String) -> Bool { searching || expanded[key] != false }
        func repoRows(_ repo: NavRepo, underPins: Bool) {
            let isOpen = !repo.branches.isEmpty && open("g:\(repo.id)")
            rows.append(.repo(repo, expanded: isOpen, underPins: underPins))
            guard isOpen else { return }
            for (index, branch) in repo.branches.enumerated() {
                let headed = isHeaded(branch, at: index)
                if headed {
                    // Listed worktrees always hold at least one conversation session (`SessionNavigation.repo`).
                    let branchOpen = open("b:\(branch.id)")
                    rows.append(.branch(branch, repo: repo, expanded: branchOpen))
                    if branchOpen {
                        rows += branch.sessions.map { .session($0, branch: branch, repo: repo, headed: true) }
                    }
                } else {
                    rows += branch.sessions.map { .session($0, branch: branch, repo: repo, headed: false) }
                }
            }
        }
        if !nav.pinned.isEmpty {
            let isOpen = open("pins")
            rows.append(.pins(expanded: isOpen, lead: isOpen ? .none : lead(nav.pinned.flatMap(\.sessions))))
            if isOpen { for repo in nav.pinned { repoRows(repo, underPins: true) } }
        }
        for domain in nav.domains {
            let isOpen = open("d:\(domain.id)")
            let inside = domain.devices.flatMap(\.repos).flatMap(\.sessions)
            rows.append(.domain(domain, expanded: isOpen, lead: isOpen ? .none : lead(inside)))
            guard isOpen else { continue }
            for device in domain.devices {
                let deviceOpen = !device.repos.isEmpty && open("n:\(device.id)")
                rows.append(
                    .device(
                        device, expanded: deviceOpen, lead: deviceOpen ? .none : lead(device.repos.flatMap(\.sessions)))
                )
                if deviceOpen { for repo in device.repos { repoRows(repo, underPins: false) } }
            }
        }
        if !nav.archived.isEmpty {
            let isOpen = searching || archiveOpen
            rows.append(.archive(count: nav.archived.count, open: isOpen))
            if isOpen { rows += nav.archived.map { .archived($0) } }
        }
        return rows
    }

    /// A folded row's end: its lead session's state (an unreachable one a hollow ring, a seen one nothing).
    static func lead(_ sessions: [SessionListEntry]) -> SessionDotState {
        sessions.filter { $0.archivedAt == nil }.leadSession?.dotState ?? .none
    }

    /// Where this row sits among its siblings for reordering; nil when it has none to move among.
    public func place(in nav: SessionNavigation, layout: NavigationLayout) -> NavigationPlace? {
        let place: NavigationPlace?
        switch self {
        case .domain(let domain, _, _):
            place = NavigationPlace(key: .domains, id: domain.id, all: nav.order, visible: nav.domains.map(\.id))
        case .device(let device, _, _):
            place = nav.domains.first { $0.id == device.domainID }.map {
                NavigationPlace(
                    key: .devices(device.domainID), id: device.id, all: $0.order, visible: $0.devices.map(\.id))
            }
        case .repo(let repo, _, let underPins):
            if underPins {
                place = NavigationPlace(key: .pins, id: repo.id, all: layout.pins, visible: nav.pinned.map(\.id))
            } else {
                let device = nav.domains.flatMap(\.devices).first { $0.repos.contains { $0.id == repo.id } }
                place = device.map {
                    NavigationPlace(key: .repos($0.id), id: repo.id, all: $0.order, visible: $0.repos.map(\.id))
                }
            }
        case .branch(let branch, let repo, _):
            let ids = repo.branches.map(\.id)
            place = NavigationPlace(key: .branches(repo.id), id: branch.id, all: ids, visible: ids)
        case .session(let entry, let branch, _, _):
            let ids = branch.sessions.map(\.scopedID.storageKey)
            place = NavigationPlace(key: .sessions(branch.id), id: entry.scopedID.storageKey, all: ids, visible: ids)
        case .pins, .archive, .archived:
            place = nil
        }
        return place.flatMap { $0.visible.count > 1 ? $0 : nil }
    }

    /// The rows a sibling spans in `rows`: its own row and every row under it (a worktree: its row, if shown, and its
    /// sessions).
    public static func span(of place: NavigationPlace, id: String, in rows: [NavigationRow]) -> ClosedRange<Int>? {
        if place.key.rawValue.hasPrefix("branches/") {
            let indices = rows.indices.filter { index in
                switch rows[index] {
                case .branch(let branch, _, _), .session(_, let branch, _, _): branch.id == id
                default: false
                }
            }
            guard let first = indices.first, let last = indices.last else { return nil }
            return first...last
        }
        let head: String =
            switch place.key {
            case .domains: "d:\(id)"
            case _ where place.key.rawValue.hasPrefix("devices/"): "n:\(id)"
            case _ where place.key.rawValue.hasPrefix("sessions/"): "s:\(id)"
            default: "g:\(id)"
            }
        guard let first = rows.firstIndex(where: { $0.id == head }) else { return nil }
        var last = first
        while rows.indices.contains(last + 1), rows[last + 1].level > rows[first].level { last += 1 }
        return first...last
    }
}
