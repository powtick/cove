import AgentBridgeKit
import Foundation
import Testing

@testable import CoveKit

private actor RouteSockets: WebSocketTransport {
    var sockets: [String: ScriptedWebSocketConnection]
    private(set) var calls: [String] = []
    let lateDial: ControllableDelayGate?

    init(_ sockets: [String: ScriptedWebSocketConnection], lateDial: ControllableDelayGate? = nil) {
        self.sockets = sockets
        self.lateDial = lateDial
    }

    func connect(url: URL, bearerToken: String, pinnedFingerprint: Fingerprint) async throws -> any WebSocketConnection
    {
        let host = url.host ?? ""
        calls.append(host)
        if host == "stale" { throw ConnectionFailure.fingerprintMismatch }
        guard let socket = sockets[host] else { throw ConnectionFailure.network(host) }
        if host == "slow", let lateDial { try? await lateDial.wait(ms: 1) }
        return socket
    }
}

@Suite(.timeLimit(.minutes(1)))
struct HubRouteTests {
    private let credential = DomainCredential(token: "test")

    @MainActor
    @Test func firstValidHelloWinsDespiteAPinErrorAndAnEarlierWrongHub() async throws {
        let fixture = try MockHubFixture.loadDefault()
        var domain = try fixture.makeDomainRecord()
        domain.addresses = ["stale", "slow", "wrong", "good", "good/"]
        domain.remember("slow")
        let slow = ScriptedWebSocketConnection()
        let wrong = ScriptedWebSocketConnection()
        let good = ScriptedWebSocketConnection()
        let net = RouteSockets(["slow": slow, "wrong": wrong, "good": good])
        let credentials = InMemoryCredentialStore()
        let store = DomainStore(credentials: credentials, configStore: .inMemory())
        try await store.upsert(domain, credential: credential)
        let model = DomainModel(record: domain, now: { .distantPast })
        let events = RuntimeEventRecorder()
        let runtime = DomainRuntime(
            model: model, credential: credential, domainStore: store, cache: nil,
            clientVersion: "1.0.0", transport: net, onEvent: { event in Task { await events.record(event) } })
        await runtime.client.connectOnce()
        slow.yield(.opened)
        _ = try await slow.nextRequest()
        wrong.yield(.opened)
        let initial = try await wrong.nextRequest()
        wrong.yield(.binary(WireFrameCodec.rpcSuccess(id: initial.id, result: try fixture.makeInitializeResultJSON())))
        let hello = try await wrong.nextRequest()
        var impostor = fixture.hello
        impostor.hub.id = "elsewhere"
        wrong.yield(.binary(try WireFrameCodec.rpcSuccess(id: hello.id, encodable: impostor)))
        await wrong.waitUntilTerminated()
        #expect(model.connectionState == .handshaking)
        try await good.completeHandshake(fixture: fixture)
        await events.waitForState(.connected)
        while !(await slow.isClosed) {
            try Task.checkCancellation()
            await Task.yield()
        }
        #expect(await net.calls.sorted() == ["good", "slow", "stale", "wrong"])
        #expect(await slow.isClosed)
        #expect(await wrong.isClosed)
        #expect(await !good.isClosed)
        let restarted = DomainStore(credentials: credentials, configStore: .inMemory())
        #expect(try await restarted.domain(id: domain.id)?.dialAddresses.first == "good")
        let encoded = try JSONEncoder().encode(model.record)
        #expect(try JSONDecoder().decode(DomainRecord.self, from: encoded).preferredAddress == "good")
        var changed = fixture.domain
        changed.addrs = []
        await runtime.handle(.topicChanged(.domain(.init(cursor: .init(epoch: 1, seq: 1), value: changed))))
        #expect(model.record.dialAddresses.first == "good")
        changed.addrs = ["moved", "slow", "moved/"]
        await runtime.handle(.topicChanged(.domain(.init(cursor: .init(epoch: 1, seq: 2), value: changed))))
        #expect(try await restarted.domain(id: domain.id)?.preferredAddress == nil)
        #expect(await runtime.client.domain.dialAddresses == ["moved", "slow"])
        #expect(model.record.fingerprint == domain.fingerprint)
        #expect(model.connectionState == .connected)
        await runtime.client.disconnect()
        #expect(await good.isClosed)
    }

    @MainActor
    @Test func cachedRoutesRefreshOnEachConnectionButNeverRollBackALiveUpdate() async throws {
        let fixture = try MockHubFixture.loadDefault()
        let record = try fixture.makeDomainRecord()
        let model = DomainModel(record: record, now: { .distantPast })
        let key = TopicKey(topic: .domain)
        model.replaceDomain(fixture.domain, cursor: .init(epoch: 1, seq: 1))
        let server = CoordinatorMockServer(fixture: fixture)
        let coordinator = AppCoordinator(
            appStore: AppStore(domains: [model]), credentialStore: InMemoryCredentialStore(),
            configStore: .inMemory(), wsTransport: CoordinatorMockTransport(server: server))
        try await coordinator.attachFixtureDomain(record, token: "test")
        let runtime = try #require(coordinator.runtimes[record.id])
        for connection in 1...2 {
            if connection == 2 { await coordinator.retryDomain(id: record.id) }
            while await server.hostsListCallCount < connection {
                try Task.checkCancellation()
                await Task.yield()
            }
            await runtime.waitForPendingRefetches()
            #expect(await server.watchedTopics.contains("domain"))
            #expect(await server.calls[CoveOps.domainGet.name]?.count == connection)
        }
        var update = fixture.domain
        update.addrs = ["new.local"]
        let cursor = Cursor(epoch: 1, seq: 2)
        await runtime.handle(.topicChanged(.domain(.init(cursor: cursor, value: update))))
        let baseline = try await runtime.fetchAndReplaceTopic(key)
        #expect(baseline == cursor)

        var other = fixture.domain
        other.hubID = "elsewhere"
        try await server.reply(
            CoveOps.domainGet.name, with: DomainGetResult(domain: other, cursor: .init(epoch: 1, seq: 3)))
        await #expect(throws: HubIdentityMismatchError.self) { try await runtime.fetchAndReplaceTopic(key) }
        #expect(model.cursors[key] == cursor)
        #expect(model.record.addresses == ["new.local"])
        #expect(try await coordinator.domainStore.domain(id: record.id)?.addresses == ["new.local"])
        await runtime.client.disconnect()
    }

    @Test func oneFailurePerRoundWithPinMismatchAheadOfNetworkErrors() async throws {
        var domain = try MockHubFixture.loadDefault().makeDomainRecord()
        domain.addresses = ["unreachable", "stale"]
        let events = RuntimeEventRecorder()
        let client = DomainClient(
            domain: domain, credential: credential, clientVersion: "1.0.0",
            transport: RouteSockets([:]), onEvent: { await events.record($0) })
        await client.connectOnce()
        await events.waitForState(.reconnecting(attempt: 0, delayMs: 0, lastFailure: .fingerprintMismatch))
        #expect(await events.allStates().count == 2)
        #expect(await client.domain.preferredAddress == nil)
        await client.disconnect()
    }

    @Test func disconnectDuringDialClosesEvenALateSocket() async throws {
        var domain = try MockHubFixture.loadDefault().makeDomainRecord()
        domain.addresses = ["slow", "other"]
        let gate = ControllableDelayGate()
        let delayed = ScriptedWebSocketConnection()
        let other = ScriptedWebSocketConnection()
        let net = RouteSockets(["slow": delayed, "other": other], lateDial: gate)
        let client = DomainClient(
            domain: domain, credential: credential, clientVersion: "1.0.0", transport: net, onEvent: { _ in })
        await client.start()
        _ = await gate.waitForDelayCall()
        other.yield(.opened)
        _ = try await other.nextRequest()
        await client.disconnect()
        await gate.resumeNext()
        while !(await delayed.isClosed) {
            try Task.checkCancellation()
            await Task.yield()
        }
        #expect(await other.isClosed)
        #expect(await client.domain.preferredAddress == nil)
        #expect(await client.connectionState == .disconnected)
    }

    @Test func safeProbesRaceButWritesNeverFallThroughToAnotherAddress() async throws {
        let fixture = try MockHubFixture.loadDefault()
        var domain = try fixture.makeDomainRecord()
        domain.addresses = ["slow", "wrong", "good", "good/"]
        domain.remember("slow")
        let info = AuthInfo(
            hubID: domain.id, domainName: "Home", hubVersion: "1.0.0",
            api: .init(min: CoveAPI.version, max: CoveAPI.version),
            minClient: .init(desktop: "0.1.0", ios: "0.1.0"), setupDone: true)
        let gate = ControllableDelayGate()
        let transport = ScriptedHTTPTransport { request, address, _ in
            guard request.path == "/auth/info" else { throw ConnectionFailure.network("reply lost") }
            #expect(request.bearerToken == nil && request.body == nil)
            if address == "slow" { try await gate.wait(ms: 1) }
            var value = info
            if address == "wrong" { value.hubID = "another" }
            return HTTPResponse(statusCode: 200, body: try JSONEncoder().encode(value))
        }
        let target = ConnectTarget(hubID: domain.id, addrs: domain.addresses, fingerprint: domain.fingerprint.base64)
        let auth = HubAuthClient(transport: transport)
        #expect(
            try await auth.probe(target: target, clientVersion: "1.0.0") == .compatible(address: "good", info: info))
        do {
            try await auth.logout(domain: domain, credential: credential)
            Issue.record("Logout reply was lost")
        } catch is HubAuthError {}
        let client = DomainClient(
            domain: domain, credential: credential, clientVersion: "1.0.0",
            transport: RouteSockets([:]), httpTransport: transport, onEvent: { _ in })
        let route = try #require(try await client.fileTransferContext())
        #expect(route.address == "good")
        #expect(await client.domain.preferredAddress == "good")
        do {
            _ = try await FileTransferClient(transport: transport).upload(
                data: Data([1]), name: "a", mime: "text/plain", address: route.address,
                bearerToken: route.bearerToken, pinnedFingerprint: route.fingerprint)
            Issue.record("Upload reply was lost")
        } catch is FileTransferError {}
        let writes = await transport.capturedRequests().filter { $0.request.method != "GET" }
        #expect(writes.map(\.address) == ["good", "good"])
        #expect(writes.map(\.request.path) == ["/auth/logout", "/files/uploads"])
    }

    @Test func requestsFollowTheOpenConnectionWithoutTryingAnyAddress() async throws {
        let fixture = try MockHubFixture.loadDefault()
        var domain = try fixture.makeDomainRecord()
        domain.addresses = ["slow", "good"]
        let info = AuthInfo(
            hubID: domain.id, domainName: "Home", hubVersion: "1.0.0",
            api: .init(min: CoveAPI.version, max: CoveAPI.version),
            minClient: .init(desktop: "0.1.0", ios: "0.1.0"), setupDone: true)
        let body = try JSONEncoder().encode(info)
        let http = ScriptedHTTPTransport { _, _, _ in HTTPResponse(statusCode: 200, body: body) }
        let good = ScriptedWebSocketConnection()
        let events = RuntimeEventRecorder()
        let client = DomainClient(
            domain: domain, credential: credential, clientVersion: "1.0.0",
            transport: RouteSockets(["slow": ScriptedWebSocketConnection(), "good": good]), httpTransport: http,
            onEvent: { await events.record($0) })
        #expect(await client.currentAddress == nil)
        await client.connectOnce()
        try await good.completeHandshake(fixture: fixture)
        await events.waitForState(.connected)
        #expect(await client.currentAddress == "good")

        let probed = await http.capturedRequests().count
        for _ in 1...2 { #expect(try await client.fileTransferContext()?.address == "good") }
        #expect(await http.capturedRequests().count == probed)
        let auth = HubAuthClient(transport: http)
        #expect(try await auth.fetchInfo(for: domain, at: "good") == info)
        try await auth.logout(domain: domain, credential: credential, at: "good")
        let sent = await http.capturedRequests().dropFirst(probed)
        #expect(sent.map(\.address) == ["good", "good"])
        #expect(sent.map(\.request.path) == ["/auth/info", "/auth/logout"])

        // Without a connection the way has to be found again.
        await client.disconnect()
        #expect(await client.currentAddress == nil)
        _ = try await client.fileTransferContext()
        #expect(await http.capturedRequests().count > probed + 2)
    }
}

extension HubRouteTests {
    @Test(arguments: ["success", "failure", "stall"])
    func directBeforeSavedRelay(_ outcome: String) async throws {
        let fixture = try MockHubFixture.loadDefault()
        var domain = try fixture.makeDomainRecord()
        let direct = outcome == "failure" ? "stale" : "lan"
        domain.replaceAddresses([direct, "relay"], relayAddr: "relay")
        domain.remember("relay")
        let local = ScriptedWebSocketConnection()
        let relay = ScriptedWebSocketConnection()
        let net = RouteSockets(["lan": local, "relay": relay])
        let events = RuntimeEventRecorder()
        let delay = ControllableDelayGate()
        let client = DomainClient(
            domain: domain, credential: credential, clientVersion: "1.0.0", transport: net,
            sleepMs: { try await delay.wait(ms: $0) }, onEvent: { await events.record($0) })
        await client.connectOnce()
        if outcome == "stall" {
            local.yield(.opened)
            _ = try await local.nextRequest()
            await delay.waitForPendingDelay(ms: 2_000)
            #expect(await net.calls == ["lan"])
            await delay.resumeFirst(ms: 2_000)
        }
        try await (outcome == "success" ? local : relay).completeHandshake(fixture: fixture)
        await events.waitForState(.connected)
        let expected = outcome == "success" ? [direct] : [direct, "relay"]
        #expect(await net.calls == expected)
        #expect(await client.currentAddress == expected.last)
        await client.disconnect()
    }

    @Test func reconnectAfterWriteAndTransfersReattachesOpenTerminal() async throws {
        let fixture = try MockHubFixture.loadDefault()
        var domain = try fixture.makeDomainRecord()
        domain.addresses = ["relay"]
        let pin = domain.fingerprint
        let local = ScriptedWebSocketConnection()
        let relay = ScriptedWebSocketConnection()
        let events = RuntimeEventRecorder()
        let delay = ControllableDelayGate()
        let body = try JSONEncoder().encode(
            AuthInfo(
                hubID: domain.id, domainName: "Home", hubVersion: "1.0.0",
                api: .init(min: CoveAPI.version, max: CoveAPI.version),
                minClient: .init(desktop: "0.1.0", ios: "0.1.0"), setupDone: true))
        let http = ScriptedHTTPTransport { request, address, fingerprint in
            #expect(fingerprint == pin && address == "lan")
            #expect(request.bearerToken == nil)
            return HTTPResponse(
                statusCode: 200, body: request.path == "/healthz" ? Data(#"{"status":"ok"}"#.utf8) : body)
        }
        let client = DomainClient(
            domain: domain, credential: credential, clientVersion: "1.0.0",
            transport: RouteSockets(["lan": local, "relay": relay]), httpTransport: http,
            sleepMs: { try await delay.wait(ms: $0) }, onEvent: { await events.record($0) })
        await client.connectOnce()
        try await relay.completeHandshake(fixture: fixture)
        await events.waitForState(.connected)
        domain.replaceAddresses(["lan", "relay"], relayAddr: "relay")
        await client.setForeground(false)
        await client.updateDomain(domain)
        await client.checkDirect()
        #expect(await http.capturedRequests().isEmpty)
        let (texts, sink) = AsyncStream.makeStream(of: String.self)
        var shown = texts.makeAsyncIterator()
        let terminal = Task { await client.readTerminal("s1") { sink.yield($0) } }
        func respond(_ socket: ScriptedWebSocketConnection, _ text: String) async throws {
            let request = try await socket.nextRequest()
            #expect(request.method == "terminal/attach")
            let info = TerminalInfo(channel: 7, writable: true, cols: 120, rows: 30, controller: .none)
            var bytes = try WireFrameCodec.rpcSuccess(id: request.id, encodable: info)
            bytes += Frame(kind: .terminalOutput, channel: 7, payload: Data("\u{1B}c\(text)".utf8)).encoded
            socket.yield(.binary(bytes))
        }
        try await respond(relay, "first")
        #expect(await shown.next() == "first")
        async let prompt = client.callRaw(method: "session/prompt", timeoutMs: 0)
        let pending = try await relay.nextRequest()
        await client.beginTransfer()
        await client.setForeground(true)
        while !(await client.recovery.ready) {
            try Task.checkCancellation()
            await Task.yield()
        }
        await client.checkDirect()
        #expect(await http.capturedRequests().count == 4)
        #expect(await client.currentAddress == "relay")
        relay.yield(.binary(WireFrameCodec.rpcSuccess(id: pending.id, result: .object([:]))))
        let receipt = try await prompt
        #expect(receipt == .object([:]))
        #expect(await client.currentAddress == "relay")
        await client.endTransfer()
        await relay.waitUntilTerminated()
        try await local.completeHandshake(fixture: fixture)
        try await respond(local, "back")
        #expect(await shown.next() == "back")
        #expect(await client.currentAddress == "lan")
        await client.disconnect()
        terminal.cancel()
        await terminal.value
    }
}
