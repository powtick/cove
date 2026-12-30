import AgentBridgeKit
import Foundation
import Observation

extension TopicRepo {
    public var rowID: String { "\(device)::\(workspace)" }

    var input: TopicRepoInput { .init(device: device, workspace: workspace, note: note) }

    public init(project: NewSessionProject, on device: NewSessionDeviceOption) {
        self.init(
            device: device.deviceID, workspace: project.id, deviceName: device.deviceName, path: project.path,
            name: project.name, removed: false)
    }
}

/// One explicit edit, independent of the version it was made against. In particular a repeated add
/// preserves a note another client wrote and editing a removed row never adds it back.
public enum TopicRepoChange: Sendable {
    case add(TopicRepo)
    case remove(TopicRepo)
    case note(TopicRepo, String)

    func applied(to rows: [TopicRepo]) -> [TopicRepo] {
        var result = rows
        func index(_ row: TopicRepo) -> Int? {
            rows.firstIndex { $0.rowID == row.rowID }
        }
        switch self {
        case .add(let row):
            if index(row) == nil { result.append(row) }
        case .remove(let row):
            if let i = index(row) { result.remove(at: i) }
        case .note(let row, let text):
            if let i = index(row) {
                let note = text.trimmingCharacters(in: .whitespacesAndNewlines)
                result[i].note = note.isEmpty ? nil : note
            }
        }
        return result
    }
}

extension DomainModel {
    /// A dissolved topic no longer has a list entry. The hub keeps its last name on the session and workspace.
    func homeName(for session: CoveSession) -> String? {
        guard let id = session.homeTopic else { return nil }
        if let name = topics[id]?.name ?? session.homeName { return name }
        let workspace = (session.summary.workspace?.id ?? session.checkoutID).flatMap { workspaces[$0] }
        if workspace?.homeTopic == id, let name = workspace?.homeName { return name }
        return NSLocalizedString("Main Repository", comment: "")
    }

    var hasTopicHomes: Bool {
        // Only a live hello can advertise creation support, including before the first topic exists.
        hasModule(.topics) && hello?.constants.topicReposMax != nil
    }
}

/// New Topic edits a local selection per domain. An existing topic reads live snapshots and saves one
/// edit at a time. In both cases importing a project is immediately effective on its device.
@MainActor @Observable
public final class TopicRepositories {
    let coordinator: AppCoordinator
    let topicID: ScopedTopicID?
    var domainID: String?
    var drafts: [String: [TopicRepo]]
    public private(set) var saving = false
    public var failure: SessionFailure?

    public init(coordinator: AppCoordinator, topic: ScopedTopicID) {
        self.coordinator = coordinator
        topicID = topic
        domainID = topic.domainID
        drafts = [:]
    }

    init(coordinator: AppCoordinator, domainID: String?, drafts: [String: [TopicRepo]]) {
        self.coordinator = coordinator
        topicID = nil
        self.domainID = domainID
        self.drafts = drafts
    }

    public var topic: TopicEntry? { topicID.flatMap(coordinator.appStore.topic) }
    public var domain: DomainModel? { domainID.flatMap(coordinator.appStore.domain(id:)) }
    public var available: Bool { domain?.hasTopicHomes == true }
    public var rows: [TopicRepo] { topic?.repos ?? domainID.flatMap { drafts[$0] } ?? [] }
    public var full: Bool {
        rows.count >= (domain?.hello?.constants.topicReposMax ?? SharedConstants.defaults.topicReposMax ?? .max)
    }

    public func fitsNote(_ text: String) -> Bool {
        text.trimmingCharacters(in: .whitespacesAndNewlines).utf16.count
            <= (domain?.hello?.constants.topicRepoNoteMaxChars ?? SharedConstants.defaults.topicRepoNoteMaxChars ?? .max)
    }

    public var world: NewSessionWorld? { domain.map(NewSessionWorld.init(domain:)) }

    public func online(_ device: String) -> Bool {
        domain?.deviceAvailable(device) == true
    }

    public func importer(on device: String) -> NewSessionModel? {
        guard let domainID, online(device), !full else { return nil }
        let page = NewSessionModel(
            store: coordinator.appStore, coordinator: coordinator, pickNameIndex: { Int.random(in: $0) })
        page.domainID = domainID
        page.pickedDeviceID = device
        return page
    }

    public func files() -> SessionDirectory? {
        guard let topicID, let home = topic?.home, home.ready, online(home.device),
            let files = home.files, let path = home.path, let domain, let client = coordinator.client(for: domain.id)
        else { return nil }
        let model = SessionDetailModel(
            scopedID: .init(domainID: domain.id, sessionID: files), client: client,
            domainModel: domain, fileTransfer: coordinator.fileTransferClient, topicFiles: topicID)
        return SessionDirectory(session: model, path: path)
    }

    @discardableResult
    public func change(_ edit: TopicRepoChange) async -> Bool {
        guard !saving, let domain else { return false }
        failure = nil
        guard let topicID else {
            drafts[domain.id] = edit.applied(to: rows)
            return true
        }
        saving = true
        defer { saving = false }
        do {
            guard let client = coordinator.client(for: domain.id) else { throw CoveCallError.notConnected }
            var retried = false
            while let current = domain.topics[topicID.topicID], let repos = current.repos {
                let next = edit.applied(to: repos)
                guard next != repos else { return true }
                do {
                    let result = try await client.call(
                        CoveOps.topicRepos,
                        .init(topic: current.id, version: current.version, repos: next.map(\.input)))
                    domain.accept(result.topic)
                    return true
                } catch {
                    guard let rpc = SessionFailure.rpcError(error), rpc.matches(.conflict),
                        let fresh = try? rpc.data?.current?.decode(as: SessionTopic.self),
                        fresh.id == current.id, fresh.version > current.version
                    else { throw error }
                    domain.accept(fresh)
                    guard !retried else { throw error }
                    retried = true
                }
            }
            failure = SessionFailure(action: .changeTopic, reason: .changedElsewhere)
        } catch {
            failure = coordinator.topicError(error)
        }
        return false
    }
}
