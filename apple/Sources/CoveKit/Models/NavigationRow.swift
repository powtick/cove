import Foundation

/// A session's row. `depth`: how many senders it is under, which its `level` counts in. `kids`: the sessions it sent
/// out that are listed under it, all the way down; `expanded` while they show, else `lead` is the one among them that
/// waits for the user or failed. `under`: where the session that sent it out works. `topic`: it is listed at the end,
/// with the sessions in topics.
public struct SessionRowItem: Hashable, Sendable {
    public let place: PlacedSession
    public let level: Int
    public var depth = 0
    public var kids = 0
    public var expanded = false
    public var lead: SessionListEntry?
    public var under: PlacedSession?
    public var topic: TopicEntry?

    public var entry: SessionListEntry { place.entry }
    public var key: String { "s:\(entry.scopedID.storageKey)" }

    /// What its row says before its state: its topic, or, under the one that sent it out, where else it works.
    public var note: String {
        if let topic { return topic.name }
        guard let under else { return "" }
        let elsewhere = place.repo.id != under.repo.id
        let device = place.repo.group.deviceID != under.repo.group.deviceID
        let branch = !elsewhere && place.branch.id != under.branch.id
        return [
            elsewhere ? place.repo.group.repoName : "", device ? place.repo.deviceName : "",
            branch ? place.branch.group.branch : "",
        ].filter { !$0.isEmpty }.joined(separator: " · ")
    }
}

/// One row of the list (`design/fixtures/nav-rows.js`, cases in `design/usecases/session-rows.json`). Keys: `pins`,
/// `n:<device>`, `g:<repo>`, `b:<branch>`, `s:<session>`, `more:<repo>`, `topics`, `archive`, `a:<session>`. `lead`:
/// the most urgent conversation inside a folded row, nil with nothing to show.
public enum NavigationRow: Identifiable, Hashable, Sendable {
    case pins(expanded: Bool, lead: SessionListEntry?)
    case device(NavDevice, expanded: Bool, lead: SessionListEntry?)
    case repo(NavRepo, expanded: Bool, lead: SessionListEntry?, underPins: Bool)
    case branch(NavBranch, repo: NavRepo, expanded: Bool, lead: SessionListEntry?, level: Int)
    case session(SessionRowItem)
    /// The sessions a repository leaves out.
    case more(NavRepo, count: Int, lead: SessionListEntry?, level: Int)
    case topics(count: Int, expanded: Bool, lead: SessionListEntry?)
    case archive(count: Int, open: Bool)
    case archived(SessionListEntry)

    public var id: String {
        switch self {
        case .pins: "pins"
        case .device(let device, _, _): "n:\(device.id)"
        case .repo(let repo, _, _, _): "g:\(repo.id)"
        case .branch(let branch, _, _, _, _): "b:\(branch.id)"
        case .session(let item): item.key
        case .more(let repo, _, _, _): "more:\(repo.id)"
        case .topics: "topics"
        case .archive: "archive"
        case .archived(let entry): "a:\(entry.scopedID.storageKey)"
        }
    }

    /// Depth in the tree, from 1.
    public var level: Int {
        switch self {
        case .pins, .device, .topics, .archive: 1
        case .repo, .archived: 2
        case .branch(_, _, _, _, let level), .more(_, _, _, let level): level
        case .session(let item): item.level
        }
    }

    public var sessionID: ScopedSessionID? {
        switch self {
        case .session(let item): item.entry.scopedID
        case .archived(let entry): entry.scopedID
        default: nil
        }
    }

    /// What a folded row shows at its end: the most urgent conversation inside, when it is worth a mark (out of reach:
    /// the hollow ring).
    static func shown(_ sessions: [SessionListEntry]) -> SessionListEntry? {
        sessions.leadSession.flatMap { $0.dotState == .none ? nil : $0 }
    }

    /// The most urgent that waits for the user or failed.
    static func call(_ sessions: [SessionListEntry]) -> SessionListEntry? {
        sessions.filter { $0.dotState == .waiting || $0.dotState == .error }.leadSession
    }

    /// How many sessions a repository lists when nothing in it asks for more: the ones opened last.
    static let recent = 5
}

/// What the rows depend on besides the sessions. `expanded` holds only the user's choices: without one, what holds
/// sessions where they work is open, and the ones sent out by another and the ones in topics are folded, unless the
/// session on screen (`open`) is among them. Searching expands everything.
public struct NavigationFolds: Sendable {
    public var expanded: [String: Bool]
    public var archiveOpen: Bool
    public var searching: Bool
    public var open: ScopedSessionID?

    public init(
        expanded: [String: Bool] = [:], archiveOpen: Bool = false, searching: Bool = false,
        open: ScopedSessionID? = nil
    ) {
        self.expanded = expanded
        self.archiveOpen = archiveOpen
        self.searching = searching
        self.open = open
    }

    func isOpen(_ key: String) -> Bool { searching || expanded[key] != false }
}

extension NavigationRow {
    /// The rows the list shows, top to bottom.
    public static func rows(_ nav: SessionNavigation, _ folds: NavigationFolds = .init()) -> [NavigationRow] {
        var list = RowList(nav: nav, folds: folds)
        list.fill()
        return list.rows
    }
}

private struct RowList {
    let nav: SessionNavigation
    let folds: NavigationFolds
    var rows: [NavigationRow] = []

    mutating func fill() {
        if let only = nav.only {
            // One repository: its device, then all it has.
            rows.append(.device(only.device, expanded: false, lead: nil))
            branchRows(only.repo, level: 2, whole: true)
        } else {
            if !nav.pinned.isEmpty {
                let open = folds.isOpen("pins")
                rows.append(.pins(expanded: open, lead: open ? nil : NavigationRow.shown(nodes(nav.pinned))))
                if open { for repo in nav.pinned { repoRows(repo, underPins: true) } }
            }
            for device in nav.devices {
                let open = !device.repos.isEmpty && folds.isOpen("n:\(device.id)")
                rows.append(
                    .device(device, expanded: open, lead: open ? nil : NavigationRow.shown(nodes(device.repos))))
                if open { for repo in device.repos { repoRows(repo, underPins: false) } }
            }
        }
        topicRows()
        if !nav.archived.isEmpty {
            let open = folds.searching || folds.archiveOpen
            rows.append(.archive(count: nav.archived.count, open: open))
            if open { rows += nav.archived.map { .archived($0) } }
        }
    }

    private mutating func topicRows() {
        guard !nav.topics.isEmpty else { return }
        let entries = nav.topics.map(\.place.entry)
        let open = folds.expanded["topics"] ?? onScreen(entries)
        rows.append(.topics(count: entries.count, expanded: open, lead: open ? nil : NavigationRow.call(entries)))
        if open {
            rows += nav.topics.map { .session(SessionRowItem(place: $0.place, level: 2, topic: $0.topic)) }
        }
    }

    private mutating func repoRows(_ repo: NavRepo, underPins: Bool) {
        let open = !repo.branches.isEmpty && folds.isOpen("g:\(repo.id)")
        rows.append(
            .repo(repo, expanded: open, lead: open ? nil : NavigationRow.shown(nodes([repo])), underPins: underPins))
        if open { branchRows(repo, level: 3, whole: folds.searching) }
    }

    /// What a repository lists. `whole`: every session, and a row for every branch.
    private mutating func branchRows(_ repo: NavRepo, level: Int, whole: Bool) {
        let out = whole || repo.isTopicHome ? [] : leftOut(repo)
        for (index, branch) in repo.branches.enumerated() {
            let sessions = branch.sessions.filter { !out.contains($0.scopedID) }
            guard !sessions.isEmpty else { continue }
            // A plain folder's sessions and the leading primary checkout's sit right under the repository's row.
            let headed =
                !branch.group.branch.isEmpty && ((whole && !folds.searching) || !(branch.primary && index == 0))
            let open = !headed || folds.isOpen("b:\(branch.id)")
            if headed {
                let lead = open ? nil : NavigationRow.shown(sessions.flatMap(within))
                rows.append(.branch(branch, repo: repo, expanded: open, lead: lead, level: level))
            }
            guard open else { continue }
            for entry in sessions {
                sessionRows(
                    PlacedSession(entry: entry, branch: branch, repo: repo), level: headed ? level + 1 : level,
                    under: nil, depth: 0)
            }
        }
        if !out.isEmpty {
            let left = repo.sessions.filter { out.contains($0.scopedID) }
            rows.append(
                .more(
                    repo, count: left.count, lead: NavigationRow.shown(left.flatMap(within)), level: level))
        }
    }

    private mutating func sessionRows(_ place: PlacedSession, level: Int, under: PlacedSession?, depth: Int) {
        let id = place.entry.scopedID
        let kids = nav.sent[id] ?? []
        let inside = Array(within(place.entry).dropFirst())
        let open = !kids.isEmpty && (folds.expanded["s:\(id.storageKey)"] ?? onScreen(inside))
        rows.append(
            .session(
                SessionRowItem(
                    place: place, level: level, depth: depth, kids: inside.count, expanded: open,
                    lead: open ? nil : NavigationRow.call(inside), under: under)))
        if open { for kid in kids { sessionRows(kid, level: level + 1, under: place, depth: depth + 1) } }
    }

    /// The sessions a repository leaves out: all but the last opened and the ones going on.
    private func leftOut(_ repo: NavRepo) -> Set<ScopedSessionID> {
        let all = repo.sessions
        let latest = all.sorted { SessionStatusRules.compareTimestamps($0.openedAt, $1.openedAt) > 0 }
        let recent = Set(latest.prefix(NavigationRow.recent).map(\.scopedID))
        let rest = all.filter { entry in
            let nodes = within(entry)
            return !recent.contains(entry.scopedID) && !onScreen(nodes)
                && !nodes.contains { [.waiting, .error, .running].contains($0.dotState) }
        }
        // A row for one session takes as much room as the session.
        return rest.count > 1 ? Set(rest.map(\.scopedID)) : []
    }

    /// The session and all listed under it.
    private func within(_ entry: SessionListEntry) -> [SessionListEntry] {
        [entry] + (nav.sent[entry.scopedID] ?? []).flatMap { within($0.entry) }
    }

    private func onScreen(_ entries: [SessionListEntry]) -> Bool {
        entries.contains { $0.scopedID == folds.open }
    }

    private func nodes(_ repos: [NavRepo]) -> [SessionListEntry] {
        repos.flatMap(\.sessions).flatMap(within)
    }
}

extension NavigationRow {
    /// A session listed where it works: not under another, not among the ones in topics.
    private var own: SessionRowItem? {
        guard case .session(let item) = self, item.depth == 0, item.topic == nil else { return nil }
        return item
    }

    /// Where this row sits among its siblings for reordering, the ones shown in `rows`; nil when it has none to move
    /// among, or cannot move: Pinned, the ends of the list, a session under another or in a topic.
    public func place(in nav: SessionNavigation, layout: NavigationLayout, rows: [NavigationRow]) -> NavigationPlace? {
        let place: NavigationPlace?
        switch self {
        case .device(let device, _, _):
            let visible = nav.only == nil ? nav.devices.map(\.id) : [device.id]
            place = NavigationPlace(key: .devices, id: device.id, all: nav.order, visible: visible)
        case .repo(let repo, _, _, let underPins):
            guard !repo.isTopicHome else { return nil }
            if underPins {
                place = NavigationPlace(key: .pins, id: repo.id, all: layout.pins, visible: nav.pinned.map(\.id))
            } else {
                place = nav.devices.first { $0.repos.contains { $0.id == repo.id } }.map {
                    NavigationPlace(
                        key: .repos($0.id), id: repo.id, all: $0.order,
                        visible: $0.repos.filter { !$0.isTopicHome }.map(\.id))
                }
            }
        case .branch(let branch, let repo, _, _, _):
            var visible: [String] = []
            for row in rows {
                let id: String? =
                    if case .branch(let other, let at, _, _, _) = row, at.id == repo.id {
                        other.id
                    } else if let item = row.own, item.place.repo.id == repo.id {
                        item.place.branch.id
                    } else {
                        nil
                    }
                if let id, !visible.contains(id) { visible.append(id) }
            }
            place = NavigationPlace(
                key: .branches(repo.id), id: branch.id, all: repo.branches.map(\.id), visible: visible)
        case .session(let item):
            guard own != nil else { return nil }
            let branch = item.place.branch
            place = NavigationPlace(
                key: .sessions(branch.id), id: item.entry.scopedID.storageKey,
                all: branch.sessions.map(\.scopedID.storageKey),
                visible: rows.compactMap(\.own).filter { $0.place.branch.id == branch.id }
                    .map(\.entry.scopedID.storageKey))
        case .pins, .more, .topics, .archive, .archived:
            place = nil
        }
        return place.flatMap { $0.visible.count > 1 ? $0 : nil }
    }

    /// The rows a sibling spans in `rows`: its own row and every row under it (a worktree: its row, if shown, and its
    /// sessions with what they sent out).
    public static func span(of place: NavigationPlace, id: String, in rows: [NavigationRow]) -> ClosedRange<Int>? {
        if place.key.rawValue.hasPrefix("branches/") { return branchSpan(id, in: rows) }
        let head: String =
            switch place.key {
            case .devices: "n:\(id)"
            case _ where place.key.rawValue.hasPrefix("sessions/"): "s:\(id)"
            default: "g:\(id)"
            }
        guard let first = rows.firstIndex(where: { $0.id == head }) else { return nil }
        var last = first
        while rows.indices.contains(last + 1), rows[last + 1].level > rows[first].level { last += 1 }
        return first...last
    }

    private static func branchSpan(_ id: String, in rows: [NavigationRow]) -> ClosedRange<Int>? {
        let own = { (row: NavigationRow) in row.own?.place.branch.id == id }
        guard let first = rows.firstIndex(where: { $0.id == "b:\(id)" || own($0) }) else { return nil }
        var last = first
        while rows.indices.contains(last + 1) {
            let next = rows[last + 1]
            var sentOut = false
            if case .session(let item) = next { sentOut = item.depth > 0 }
            guard own(next) || sentOut else { break }
            last += 1
        }
        return first...last
    }
}
