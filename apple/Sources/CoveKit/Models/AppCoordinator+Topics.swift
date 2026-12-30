import AgentBridgeKit
import Foundation
import Observation

/// Making and changing topics (design/topics.md §4 and §5): one request per change, to the topic's own domain.
extension AppCoordinator {
    private func topicCall<Params: Encodable & Sendable, Result: Decodable & Sendable>(
        _ method: CoveMethod<Params, Result>, _ params: Params, in domainID: String
    ) async throws -> Result {
        guard let client = client(for: domainID) else { throw CoveCallError.notConnected }
        return try await client.call(method, params)
    }

    func topicError(_ error: any Error) -> SessionFailure {
        guard SessionFailure.rpcError(error)?.matches(.conflict) == true else {
            return SessionFailure(action: .changeTopic, error: error, machine: "")
        }
        return SessionFailure(
            action: .changeTopic, reason: .changedElsewhere, details: SessionFailure.details(of: error))
    }

    /// Makes a topic of a session that is there, with all it sent out.
    func makeTopic(of session: ScopedSessionID, name: String, repos: [TopicRepoInput]?) async -> SessionFailure? {
        do {
            let result = try await topicCall(
                CoveOps.topicCreate, .init(session: session.sessionID, name: name, repos: repos), in: session.domainID)
            appStore.domain(id: session.domainID)?.accept(result.topic)
            return nil
        } catch {
            let domain = appStore.domain(id: session.domainID)
            let device = domain?.sessions[session.sessionID]?.device ?? ""
            return SessionFailure.home(error, domain: domain, device: device) ?? topicError(error)
        }
    }

    /// An empty name, or the one it has, changes nothing.
    public func renameTopic(_ topic: TopicEntry, to name: String) async {
        let next = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !next.isEmpty, next != topic.name else { return }
        topicFailure = nil
        do {
            let result = try await topicCall(
                CoveOps.topicRename, .init(topic: topic.id.topicID, name: next, version: topic.version),
                in: topic.id.domainID)
            appStore.domain(id: topic.id.domainID)?.accept(result.topic)
        } catch { topicFailure = topicError(error) }
    }

    /// Takes the topic away; `closing` has the hub close its open sessions too. Whether it is gone.
    @discardableResult
    public func dissolveTopic(_ topic: TopicEntry, closing: Bool) async -> Bool {
        topicFailure = nil
        do {
            _ = try await topicCall(
                CoveOps.topicDissolve, .init(topic: topic.id.topicID, closeSessions: closing), in: topic.id.domainID)
            appStore.domain(id: topic.id.domainID)?.drop(topic: topic.id.topicID)
            return true
        } catch {
            topicFailure = topicError(error)
            return false
        }
    }

    /// The page the topic's next main session is started on: at the main one's place, with a first message that hands
    /// its work over. The user may change it or take it out; nothing else is added.
    public func replacement(for topic: TopicEntry) -> NewSessionModel {
        let model = NewSessionModel(store: appStore, coordinator: self, pickNameIndex: { Int.random(in: $0) })
        let main = appStore.domain(id: topic.id.domainID)?.sessionListEntries.first { $0.scopedID == topic.main }
        let title = main?.displayTitle ?? topic.name
        let text = String(
            format: NSLocalizedString(
                "Take over from the session “%1$@” (%2$@). First see how far it and the sessions it sent out have come.",
                comment: "The first message of a topic's next main session"),
            title, topic.main.sessionID)
        model.begin(
            .replace(topic: topic.id.topicID, main: topic.main.sessionID), in: topic.id.domainID,
            at: .again(topic.main), text: text)
        return model
    }

    /// The page a topic is started on: at the place looked at last, in a domain that has topics.
    var newTopicDomain: DomainModel? {
        let domains = appStore.domains.filter { $0.hasModule(.topics) }
        return domains.first(where: { $0.id == appStore.newSessionDomainID }) ?? domains.first
    }

    public func newTopic() -> NewSessionModel {
        let model = NewSessionModel(store: appStore, coordinator: self, pickNameIndex: { Int.random(in: $0) })
        if let start = newTopicDomain {
            model.begin(.topic(name: ""), in: start.id, at: appStore.lastViewed(in: start.id).map { .place($0) })
        }
        return model
    }

    /// The open conversations in no topic, where there are topics: each can lead one.
    var topicCandidates: [SessionListEntry] {
        let domains = appStore.domains.filter { $0.hasModule(.topics) }
        let known = Set(domains.flatMap(\.topicEntries).map(\.id))
        return domains.flatMap(\.sessionListEntries)
            .filter { $0.archivedAt == nil && $0.hasChat && $0.topic.map(known.contains) != true }
    }
}

/// The sheet a topic is made on (design/topics.md §8): its name, and what leads it, a new session or one that is there.
@MainActor
@Observable
public final class TopicFormModel: Identifiable {
    /// Left empty the topic is called as the session is.
    public var name = ""
    /// The session that is there; nil: a new one.
    public private(set) var picked: ScopedSessionID?
    /// Opened from a session's menu: that one is the main session.
    public let from: ScopedSessionID?
    public private(set) var saving = false
    public private(set) var failure: SessionFailure?

    /// The name put in: the title of the session picked, or `left`.
    @ObservationIgnored private var filled: String
    /// The name of the new session's page, left with something written on it.
    @ObservationIgnored private let left: String
    /// Where each session stood as the sheet came up, the last active first.
    @ObservationIgnored private let places: [ScopedSessionID: Int]
    @ObservationIgnored private let coordinator: AppCoordinator

    public let repositories: TopicRepositories
    @ObservationIgnored private var startDomain: String?

    /// An existing main session fixes the domain. For a new one, let people choose it before importing.
    public var repositoryDomains: [DomainModel] {
        guard picked == nil else { return [] }
        return coordinator.appStore.domains.filter { $0.hasModule(.topics) && $0.hasTopicHomes }
    }

    public func chooseRepositoryDomain(_ id: String) {
        guard repositoryDomains.contains(where: { $0.id == id }) else { return }
        startDomain = id
        repositories.domainID = id
    }

    public init(
        coordinator: AppCoordinator, from: ScopedSessionID? = nil, left: String = "", draft: NewSessionModel? = nil
    ) {
        self.coordinator = coordinator
        startDomain = draft?.domainID ?? coordinator.newTopicDomain?.id
        repositories = TopicRepositories(
            coordinator: coordinator, domainID: startDomain, drafts: draft?.repoDrafts ?? [:])
        self.left = left
        filled = left
        name = left
        let sorted = coordinator.topicCandidates.sorted {
            SessionStatusRules.compareTimestamps($0.lastActivityAt, $1.lastActivityAt) > 0
        }
        places = Dictionary(sorted.enumerated().map { ($1.scopedID, $0) }) { first, _ in first }
        self.from = from
        if let from { pick(from) }
    }

    /// The session that is to lead it. Its title goes in as the name, in place of another's but not of one written.
    public func pick(_ session: ScopedSessionID) {
        picked = session
        repositories.domainID = session.domainID
        failure = nil
        guard writtenName.isEmpty else { return }
        filled = defaultName
        name = filled
    }

    /// A new session leads it, as at first: the title that was put in goes, a name that was written stays.
    public func pickNew() {
        guard picked != nil else { return }
        picked = nil
        repositories.domainID = startDomain
        failure = nil
        guard writtenName.isEmpty else { return }
        filled = left
        name = left
    }

    /// Apply the form only on Next. Cancelling it leaves the page's own draft alone.
    public func start(_ page: NewSessionModel) {
        guard !page.isCreating else { return }
        if let id = repositories.domainID { page.chooseDomain(id) }
        page.repoDrafts = repositories.drafts
        page.topicName = givenName
    }

    /// The name in the field.
    public var givenName: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }

    /// The name as written by the user; empty while there is none but the one put in.
    var writtenName: String { name == filled ? "" : givenName }

    private var entries: [SessionListEntry] {
        coordinator.appStore.domains.filter { $0.hasModule(.topics) }.flatMap(\.sessionListEntries)
    }

    /// The name of the session picked.
    public var defaultName: String {
        let title = picked.flatMap { id in entries.first { $0.scopedID == id }?.displayTitle } ?? ""
        return String(title.prefix(NewSessionModel.longestTopicName))
    }

    /// The sessions to choose from. None moves while they go on working, so that a tap meets the row it was meant for;
    /// those started since follow at the end.
    public var existing: [SessionListEntry] {
        coordinator.topicCandidates.sorted {
            places[$0.scopedID, default: .max] < places[$1.scopedID, default: .max]
        }
    }

    /// How many sessions come along with one, closed ones too.
    public func along(_ session: ScopedSessionID) -> Int {
        TopicRules.takenAlong(by: session, in: entries.filter { $0.scopedID.domainID == session.domainID }).count - 1
    }

    /// Makes the topic of the session picked, its main one; nil when it could not be made (`failure` says why).
    public func create() async -> ScopedSessionID? {
        guard !saving, let picked else { return nil }
        saving = true
        failure = nil
        defer { saving = false }
        let given = givenName.prefix(NewSessionModel.longestTopicName)
        failure = await coordinator.makeTopic(
            of: picked, name: given.isEmpty ? defaultName : String(given),
            repos: repositories.available ? repositories.rows.map(\.input) : nil)
        return failure == nil ? picked : nil
    }
}
