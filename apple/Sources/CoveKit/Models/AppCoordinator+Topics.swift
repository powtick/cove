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

    private func failure(_ error: any Error) -> SessionFailure {
        guard SessionFailure.rpcError(error)?.matches(.conflict) == true else {
            return SessionFailure(action: .changeTopic, error: error, machine: "")
        }
        return SessionFailure(
            action: .changeTopic, reason: .changedElsewhere, details: SessionFailure.details(of: error))
    }

    /// Makes a topic of a session that is there, with all it sent out.
    func makeTopic(of session: ScopedSessionID, name: String) async -> SessionFailure? {
        do {
            let result = try await topicCall(
                CoveOps.topicCreate, .init(session: session.sessionID, name: name), in: session.domainID)
            appStore.domain(id: session.domainID)?.accept(result.topic)
            return nil
        } catch { return failure(error) }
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
        } catch { topicFailure = failure(error) }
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
            topicFailure = failure(error)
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
}

/// The form that makes a topic (design/topics.md §4): its name, and the main session, a new one or one that is there.
@MainActor
@Observable
public final class TopicFormModel: Identifiable {
    public enum Main: Hashable, Sendable { case fresh, existing }

    public var name = ""
    public var main = Main.fresh { didSet { failure = nil } }
    public var picked: ScopedSessionID? { didSet { failure = nil } }
    /// Opened from a session's menu: that one is the main session.
    public let from: ScopedSessionID?
    /// The new-session page's own choices, on a model of its own.
    public let box: NewSessionModel
    public private(set) var saving = false
    private var ownFailure: SessionFailure?

    @ObservationIgnored private let coordinator: AppCoordinator

    /// The hub takes no longer name.
    static let longest = 80

    public init(coordinator: AppCoordinator, from: ScopedSessionID? = nil) {
        self.coordinator = coordinator
        self.from = from
        box = NewSessionModel(
            store: coordinator.appStore, coordinator: coordinator, pickNameIndex: { Int.random(in: $0) })
        if let from {
            (main, picked) = (.existing, from)
            name = String((entries.first { $0.scopedID == from }?.displayTitle ?? "").prefix(Self.longest))
        }
        let start = domains.first { $0.id == coordinator.appStore.newSessionDomainID } ?? domains.first
        if let start { choose(domain: start.id) }
    }

    /// The domains that have topics.
    public var domains: [DomainModel] { coordinator.appStore.domains.filter { $0.hasModule(.topics) } }

    /// Where a new main session starts: at the place looked at last in that domain.
    public func choose(domain id: String) {
        let last = coordinator.appStore.lastViewed(in: id)
        box.begin(.topic(name: ""), in: id, at: last.map { .place($0) })
    }

    public var failure: SessionFailure? {
        get { ownFailure ?? box.failure }
        set {
            ownFailure = newValue
            box.failure = newValue
        }
    }

    private var entries: [SessionListEntry] { domains.flatMap(\.sessionListEntries) }
    private var known: Set<ScopedTopicID> { Set(domains.flatMap(\.topicEntries).map(\.id)) }

    /// The open conversations in no topic, the last active first, that match.
    public func existing(_ query: String) -> [SessionListEntry] {
        let known = known
        return
            entries
            .filter { entry in
                entry.archivedAt == nil && entry.hasChat && entry.topic.map(known.contains) != true
                    && entry.matches(query: query)
            }
            .sorted { SessionStatusRules.compareTimestamps($0.lastActivityAt, $1.lastActivityAt) > 0 }
    }

    /// How many sessions come along with one, closed ones too.
    public func along(_ session: ScopedSessionID) -> Int {
        TopicRules.takenAlong(by: session, in: entries.filter { $0.scopedID.domainID == session.domainID }).count - 1
    }

    private var written: String {
        String(name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(Self.longest))
    }

    public var canCreate: Bool {
        guard !saving, !written.isEmpty else { return false }
        return main == .existing ? picked != nil : box.canSend
    }

    /// Makes the topic; its main session, or nil when it could not be made (`failure` says why).
    public func create() async -> ScopedSessionID? {
        guard canCreate else { return nil }
        saving = true
        failure = nil
        defer { saving = false }
        if main == .fresh {
            box.purpose = .topic(name: written)
            return await box.create()
        }
        guard let picked else { return nil }
        ownFailure = await coordinator.makeTopic(of: picked, name: written)
        return ownFailure == nil ? picked : nil
    }
}
