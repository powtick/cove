import Foundation
import Observation

/// What a setup terminal does for an agent on a device (`design/modules.md` §4).
public enum AgentSetupKind: String, Hashable, Sendable {
    case install, update, login
}

extension DeviceAgent {
    /// What its row offers besides signing in: installing it, or updating it when its node knows a newer version.
    public var offer: AgentSetupKind? {
        guard installed else { return installable ? .install : nil }
        return latestVersion == nil ? nil : .update
    }

    public var signedOut: Bool { installed && (login.state == .required || login.state == .expired) }

    /// Also when the node cannot tell.
    public var offersSignIn: Bool { installed && login.state != .ok }
}

/// The setup an agent's row and page show.
public struct AgentSetup: Equatable, Sendable {
    public enum State: Sendable { case running, stopping, failed }

    public let kind: AgentSetupKind
    public let state: State
    /// The setup terminal; none until the hub answered.
    public var session: String?
    /// The end of a failed install's or update's output, as the node kept it.
    public var output = ""
    /// The sign-in page hands back a code to type into the terminal.
    public var pastesCode = false
}

/// What a sign-in terminal asks for, as its node recognized it (`_cove/agent/login_hinted`).
public struct AgentLoginHint: Equatable, Sendable {
    public private(set) var link: URL?
    public private(set) var code: String?

    /// The first link is the sign-in page; one that comes with a code is the page for that code.
    mutating func add(link text: String?, code: String?) {
        let page = text.flatMap(URL.init(string:)).flatMap { $0.scheme == "https" ? $0 : nil }
        link = code == nil ? link ?? page : page ?? link
        self.code = code ?? self.code
    }
}

/// Installing, updating and signing in to one domain's agents. A setup runs on its node, whichever client started it
/// and whether or not the app is open, so what the node reports leads. This adds only what the app did itself: the
/// setups it started, until the node reports them, and the failures closed here.
@MainActor
@Observable
public final class AgentSetups {
    struct Key: Hashable {
        let device: String
        let agent: String
    }

    /// A setup started here. `failed`: a sign-in that ended without the agent being signed in, which no node reports.
    private struct Started: Equatable {
        let id: Int
        let kind: AgentSetupKind
        /// The agent's last setup that ended when this one started.
        let before: String?
        var session: String?
        var state = AgentSetup.State.running
        /// When the node had looked at the agent, in the last report that had this one running.
        var seen: String?
    }

    private var started: [Key: Started] = [:]
    /// By session; only while the sign-in runs.
    private var hints: [String: AgentLoginHint] = [:]
    private var closed: Set<String> = []
    @ObservationIgnored private var nextID = 0

    public init() {}

    /// The setup `agent` shows, if any.
    public func setup(of agent: DeviceAgent, on device: String) -> AgentSetup? {
        let own = started[Key(device: device, agent: agent.agent)]
        if let setup = agent.setup, let kind = AgentSetupKind(rawValue: setup.kind.rawValue) {
            // Until the hub answered, the one running is ours or the one ours will join.
            let stopping = own?.state == .stopping && own?.session == setup.session
            return AgentSetup(
                kind: kind, state: stopping ? .stopping : .running, session: setup.session,
                pastesCode: setup.pastesCode == true)
        }
        if let own, own.state != .failed { return AgentSetup(kind: own.kind, state: own.state, session: own.session) }
        if let failed = agent.failedSetup, !closed.contains(failed.session),
            let kind = AgentSetupKind(rawValue: failed.kind.rawValue)
        {
            return AgentSetup(kind: kind, state: .failed, session: failed.session, output: failed.output)
        }
        return own.map { AgentSetup(kind: $0.kind, state: .failed, session: $0.session) }
    }

    public func hint(for session: String?) -> AgentLoginHint? {
        session.flatMap { hints[$0] }
    }

    /// What one button does for all of them; nil with fewer than two to do.
    public func all(_ agents: [DeviceAgent], on device: String) -> [(agent: String, kind: AgentSetupKind)]? {
        let todo = agents.compactMap { agent -> (agent: String, kind: AgentSetupKind)? in
            let state = setup(of: agent, on: device)?.state
            guard let kind = agent.offer, state == nil || state == .failed else { return nil }
            return (agent.agent, kind)
        }
        return todo.count < 2 ? nil : todo
    }

    /// Close: the failure goes, and the row offers again what it did.
    public func close(_ agent: DeviceAgent, on device: String) {
        started[Key(device: device, agent: agent.agent)] = nil
        if let session = agent.failedSetup?.session { closed.insert(session) }
    }

    // MARK: - What the app does

    /// Shows it at once; the returned id names this start to `answered` and `refused`.
    func start(_ kind: AgentSetupKind, _ key: Key, of agent: DeviceAgent?) -> Int {
        nextID += 1
        started[key] = Started(id: nextID, kind: kind, before: agent?.finishedSetup?.session)
        return nextID
    }

    func answered(_ id: Int, _ key: Key, session: String) {
        if started[key]?.id == id { started[key]?.session = session }
    }

    func refused(_ id: Int, _ key: Key) {
        if started[key]?.id == id { started[key] = nil }
    }

    func stop(_ kind: AgentSetupKind, _ key: Key, of agent: DeviceAgent?, session: String) {
        nextID += 1
        let seen = agent?.setup?.session == session ? agent?.checkedAt.rawValue : started[key]?.seen
        started[key] = Started(
            id: nextID, kind: kind, before: agent?.finishedSetup?.session, session: session, state: .stopping,
            seen: seen)
    }

    func stopFailed(_ key: Key, session: String) {
        if started[key]?.session == session, started[key]?.state == .stopping { started[key]?.state = .running }
    }

    // MARK: - What the hub says

    func hinted(_ params: AgentLoginHintedParams) {
        hints[params.session, default: AgentLoginHint()].add(link: params.url, code: params.code)
    }

    /// Lets go of what is over, and of the links and codes with it. Not while the node is away.
    func settle(_ devices: [String: Device]) {
        let agents = devices.values.flatMap { $0.node?.agents ?? [] }
        var next = started
        for (key, own) in started {
            guard let agent = devices.agent(key) else {
                next[key] = nil
                continue
            }
            if devices[key.device]?.nodeOnline == true { next[key] = settled(own, agent) }
        }
        if next != started { started = next }
        let going = next.values.filter { $0.state != .failed }
        let running = Set(agents.compactMap { $0.setup?.session } + going.compactMap(\.session))
        // A link can come before the hub's answer names the session it belongs to.
        let waiting = going.contains { $0.session == nil }
        let finished = Set(agents.compactMap { $0.finishedSetup?.session })
        let kept = hints.filter { !finished.contains($0.key) && (waiting || running.contains($0.key)) }
        if kept.count != hints.count { hints = kept }
    }

    /// Whether the node says that a setup started here is over. A report without `setup` alone does not: there is none
    /// either while the node is away, nor from the hub's own records right after it is back.
    private func isOver(_ own: Started, _ agent: DeviceAgent) -> Bool {
        guard agent.setup == nil else { return false }
        if let last = agent.finishedSetup?.session { return last == own.session || last != own.before }
        // A node or hub without `finished_setup`: it had this one running, and the node has looked at the agent again since.
        return own.seen.map { agent.checkedAt.rawValue > $0 } ?? false
    }

    private func settled(_ own: Started, _ agent: DeviceAgent) -> Started? {
        if own.state == .failed { return agent.signedOut ? own : nil }
        guard isOver(own, agent) else {
            var running = own
            if own.session != nil, own.session == agent.setup?.session { running.seen = agent.checkedAt.rawValue }
            return running
        }
        guard own.kind == .login, own.state == .running, agent.signedOut else { return nil }
        var ended = own
        ended.state = .failed
        return ended
    }
}

extension [String: Device] {
    func agent(_ key: AgentSetups.Key) -> DeviceAgent? {
        self[key.device]?.node?.agents.first { $0.agent == key.agent }
    }
}
