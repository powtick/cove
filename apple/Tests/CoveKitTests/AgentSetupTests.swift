import AgentBridgeKit
import Foundation
import Testing

@testable import CoveKit

/// `design/modules.md` §4 “Agents”: what a row offers, and how a setup started here follows its node's reports.
@Suite("Agent setups")
@MainActor
struct AgentSetupTests {
    private static func agent(
        _ id: String = "claude", version: String? = "2.4.0", latest: String? = nil,
        login: DeviceAgent.Login.State = .ok, setup: DeviceAgent.Setup? = nil, failed: DeviceAgent.FailedSetup? = nil,
        finished: String? = nil, minute: Int = 0
    ) -> DeviceAgent {
        DeviceAgent(
            agent: id, name: id, installed: version != nil, installable: true, version: version, latestVersion: latest,
            login: .init(state: login), setup: setup, failedSetup: failed,
            finishedSetup: finished.map { .init(session: $0) },
            checkedAt: .init(rawValue: "2026-12-23T00:0\(minute):00.000Z"))
    }

    /// One domain whose node reports what the test says.
    private func domain(_ agents: [DeviceAgent]) throws -> (DomainModel, report: ([DeviceAgent], Bool) -> Void) {
        let fixture = try MockHubFixture.loadDefault()
        let model = DomainModel(record: try fixture.makeDomainRecord())
        var device = try #require(fixture.devices.first { $0.node != nil })
        device.id = "mac"
        let base = device
        let report = { (agents: [DeviceAgent], online: Bool) in
            var next = base
            next.node?.agents = agents
            next.node?.online = online
            model.replaceDevices([next], cursor: nil)
        }
        report(agents, true)
        return (model, report)
    }

    private let key = AgentSetups.Key(device: "mac", agent: "claude")

    @Test func rowsOfferWhatTheNodeReports() {
        let missing = Self.agent(version: nil, login: .unknown)
        #expect(missing.offer == .install && !missing.offersSignIn && !missing.signedOut)
        let behind = Self.agent(latest: "2.4.1", login: .required)
        #expect(behind.offer == .update && behind.offersSignIn && behind.signedOut)
        let expired = Self.agent(login: .expired)
        #expect(expired.offer == nil && expired.offersSignIn && expired.signedOut)
        let unsure = Self.agent(login: .unknown)
        #expect(unsure.offersSignIn && !unsure.signedOut)
        #expect(Self.agent().offer == nil && !Self.agent().offersSignIn)
        var elsewhere = missing
        elsewhere.installable = false
        #expect(elsewhere.offer == nil)
    }

    @Test func oneButtonNeedsTwoAndLeavesOutWhatRuns() {
        let setups = AgentSetups()
        let missing = Self.agent("agy", version: nil)
        let behind = Self.agent(latest: "2.4.1")
        #expect(setups.all([missing, Self.agent("codex")], on: "mac") == nil)
        #expect(setups.all([missing, behind], on: "mac")?.map(\.kind) == [.install, .update])
        let running = Self.agent("agy", version: nil, setup: .init(kind: .install, session: "s1"))
        #expect(setups.all([running, behind], on: "mac") == nil)
        let failed = Self.agent("agy", version: nil, failed: .init(kind: .install, session: "s1", output: "no"))
        #expect(setups.all([failed, behind], on: "mac")?.count == 2)
    }

    @Test func aSetupShowsAtOnceAndGoesWhenItsNodeIsDone() throws {
        let behind = Self.agent(latest: "2.4.1")
        let (model, report) = try domain([behind])
        let setups = model.agentSetups
        let id = setups.start(.update, key, of: behind)
        #expect(setups.setup(of: behind, on: "mac") == AgentSetup(kind: .update, state: .running))
        // Reports in between, before the hub answered and before the node tells of it, change nothing.
        report([behind], true)
        setups.answered(id, key, session: "s1")
        report([behind], true)
        #expect(setups.setup(of: behind, on: "mac")?.session == "s1")

        let running = Self.agent(latest: "2.4.1", setup: .init(kind: .update, session: "s1"))
        report([running], true)
        #expect(setups.setup(of: running, on: "mac")?.state == .running)
        // While the node is away it cannot be over.
        report([behind], false)
        #expect(setups.setup(of: behind, on: "mac")?.session == "s1")
        // Back, but the hub still has only what it recorded.
        report([behind], true)
        #expect(setups.setup(of: behind, on: "mac")?.session == "s1")
        let done = Self.agent(version: "2.4.1", finished: "s1")
        report([done], true)
        #expect(setups.setup(of: done, on: "mac") == nil)
    }

    @Test func aSetupNeverReportedRunningEndsAllTheSame() throws {
        let out = Self.agent(login: .required, finished: "s0")
        let (model, report) = try domain([out])
        let setups = model.agentSetups
        let first = setups.start(.login, key, of: out)
        model.apply(.agentLoginHinted(.init(session: "s1", kind: .url, url: "https://example.com/device")))
        // The last one that ended is the one before.
        report([out], true)
        setups.answered(first, key, session: "s1")
        report([out], true)
        #expect(setups.setup(of: out, on: "mac")?.state == .running && setups.hint(for: "s1") != nil)
        let ended = Self.agent(login: .required, finished: "s1")
        report([ended], true)
        #expect(setups.setup(of: ended, on: "mac") == AgentSetup(kind: .login, state: .failed, session: "s1"))
        #expect(setups.hint(for: "s1") == nil)

        // One that ends before the hub answers; the answer does not bring it back.
        let second = setups.start(.update, key, of: ended)
        let done = Self.agent(finished: "s2")
        report([done], true)
        setups.answered(second, key, session: "s2")
        #expect(setups.setup(of: done, on: "mac") == nil)
    }

    @Test func anOlderNodeThatNamesNoFinishedSetupIsTakenAtItsNextLook() throws {
        let running = Self.agent(latest: "2.4.1", setup: .init(kind: .update, session: "s1"), minute: 1)
        let (model, report) = try domain([Self.agent(latest: "2.4.1")])
        let setups = model.agentSetups
        setups.answered(setups.start(.update, key, of: nil), key, session: "s1")
        report([running], true)
        let recorded = Self.agent(latest: "2.4.1", minute: 1)
        report([recorded], true)
        #expect(setups.setup(of: recorded, on: "mac")?.state == .running)
        let done = Self.agent(version: "2.4.1", minute: 2)
        report([done], true)
        #expect(setups.setup(of: done, on: "mac") == nil)
    }

    @Test func aFailureKeepsItsOutputUntilClosedOrTriedAgain() throws {
        let failed = Self.agent(
            latest: "2.4.1", failed: .init(kind: .update, session: "s1", output: "curl: (6) no host"))
        let (model, report) = try domain([failed])
        let setups = model.agentSetups
        // Also one another client started, or that ended while the app was closed.
        let shown = try #require(setups.setup(of: failed, on: "mac"))
        #expect(shown.state == .failed && shown.output == "curl: (6) no host")
        // One that ends at once is reported failed before the hub answers.
        let id = setups.start(.update, key, of: nil)
        #expect(setups.setup(of: failed, on: "mac")?.state == .running)
        setups.answered(id, key, session: "s2")
        let again = Self.agent(
            latest: "2.4.1", failed: .init(kind: .update, session: "s2", output: "again"), finished: "s2")
        report([again], true)
        #expect(setups.setup(of: again, on: "mac")?.output == "again")
        setups.close(again, on: "mac")
        #expect(setups.setup(of: again, on: "mac") == nil && again.offer == .update)
        // Closing hides that failure only.
        #expect(setups.setup(of: failed, on: "mac")?.state == .failed)
    }

    @Test func aSignInFailsWhenItEndsSignedOutUnlessStopped() throws {
        let out = Self.agent(login: .required)
        let signing = Self.agent(login: .required, setup: .init(kind: .login, session: "s1", pastesCode: true))
        let (model, report) = try domain([out])
        let setups = model.agentSetups
        setups.answered(setups.start(.login, key, of: nil), key, session: "s1")
        report([signing], true)
        #expect(setups.setup(of: signing, on: "mac")?.pastesCode == true)
        let ended = Self.agent(login: .required, finished: "s1")
        report([ended], true)
        #expect(setups.setup(of: ended, on: "mac") == AgentSetup(kind: .login, state: .failed, session: "s1"))
        report([Self.agent()], true)
        #expect(setups.setup(of: Self.agent(), on: "mac") == nil)

        let next = Self.agent(login: .required, setup: .init(kind: .login, session: "s2"))
        report([next], true)
        setups.stop(.login, key, of: nil, session: "s2")
        #expect(setups.setup(of: next, on: "mac")?.state == .stopping)
        setups.stopFailed(key, session: "s2")
        #expect(setups.setup(of: next, on: "mac")?.state == .running)
        setups.stop(.login, key, of: next, session: "s2")
        let stopped = Self.agent(login: .required, finished: "s2")
        report([stopped], true)
        #expect(setups.setup(of: stopped, on: "mac") == nil)
    }

    @Test func aRefusedStartLeavesTheRowAsItWas() throws {
        let (model, _) = try domain([Self.agent(latest: "2.4.1")])
        let setups = model.agentSetups
        let first = setups.start(.update, key, of: nil)
        let second = setups.start(.update, key, of: nil)
        setups.refused(first, key)
        #expect(setups.setup(of: Self.agent(latest: "2.4.1"), on: "mac") != nil)
        setups.refused(second, key)
        #expect(setups.setup(of: Self.agent(latest: "2.4.1"), on: "mac") == nil)
    }

    @Test func signInLinksAndCodesAreKeptWhileItRuns() throws {
        let signing = Self.agent(login: .required, setup: .init(kind: .login, session: "s1"))
        let (model, report) = try domain([signing])
        func hint(_ url: String?, _ code: String? = nil) {
            model.apply(.agentLoginHinted(.init(session: "s1", kind: .url, url: url, code: code)))
        }
        hint("javascript:alert(1)")
        #expect(model.agentSetups.hint(for: "s1")?.link == nil)
        hint("https://example.com/device")
        hint("https://example.com/help")
        #expect(model.agentSetups.hint(for: "s1")?.link?.path == "/device")
        hint("https://example.com/activate", "K7QM-2XRPT")
        let kept = model.agentSetups.hint(for: "s1")
        #expect(kept?.link?.path == "/activate" && kept?.code == "K7QM-2XRPT")
        report([Self.agent()], true)
        #expect(model.agentSetups.hint(for: "s1") == nil)
    }

    @Test(.timeLimit(.minutes(1)))
    func startingJoinsTheOneRunningAndStoppingClosesIt() async throws {
        let fixture = try MockHubFixture.loadDefault()
        let server = CoordinatorMockServer(fixture: fixture)
        let coordinator = AppCoordinator(
            credentialStore: InMemoryCredentialStore(), configStore: .inMemory(),
            wsTransport: CoordinatorMockTransport(server: server))
        let record = try fixture.makeDomainRecord()
        try await coordinator.attachFixtureDomain(record, token: "tok-1")
        let model = try #require(coordinator.appStore.domain(id: record.id))
        while model.connectionState != .connected || model.devices.isEmpty {
            try Task.checkCancellation()
            await Task.yield()
        }
        let device = try #require(fixture.devices.first { $0.node?.agents.isEmpty == false && $0.nodeOnline })
        var agent = try #require(device.node?.agents.first)
        (agent.setup, agent.failedSetup) = (nil, nil)

        func start(_ kind: AgentSetupKind) async throws {
            try await coordinator.startSetup(kind, agent: agent.agent, deviceID: device.id, domainID: record.id)
        }
        try await server.reply(CoveOps.agentUpdate.name, with: AgentInstallResult(session: "s1"))
        try await start(.update)
        #expect(model.agentSetups.setup(of: agent, on: device.id)?.session == "s1")
        let sent = try #require(await server.calls[CoveOps.agentUpdate.name]?.first)
        #expect(sent["device"]?.stringValue == device.id && sent["agent"]?.stringValue == agent.agent)

        var running = CoveErrorData(name: CoveErrorName.setupInProgress.rawValue, retryable: false)
        running.session = "s2"
        try await server.reject(CoveOps.agentLogin.name, with: running)
        try await start(.login)
        #expect(model.agentSetups.setup(of: agent, on: device.id)?.session == "s2")

        await server.reject(CoveOps.agentInstall.name, name: CoveErrorName.hostUnreachable.rawValue)
        await #expect(throws: CoveCallError.self) { try await start(.install) }
        #expect(model.agentSetups.setup(of: agent, on: device.id) == nil)

        try await coordinator.stopSetup(
            .login, session: "s2", agent: agent.agent, deviceID: device.id, domainID: record.id)
        #expect(await server.calls["session/close"]?.first?["session"]?.stringValue == "s2")
        #expect(model.agentSetups.setup(of: agent, on: device.id)?.state == .stopping)
    }
}
