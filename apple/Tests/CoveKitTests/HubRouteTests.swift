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
    @Test func localConnectionWinsWithoutContactingSavedRelay() async throws {
        let fixture = try MockHubFixture.loadDefault()
        var domain = try fixture.makeDomainRecord()
        domain.replaceAddresses(["lan", "relay"], lanFirst: true)
        domain.remember("relay")
        let local = ScriptedWebSocketConnection()
        let net = RouteSockets(["lan": local])
        let events = RuntimeEventRecorder()
        let delay = ControllableDelayGate()
        let client = DomainClient(
            domain: domain, credential: credential, clientVersion: "1.0.0", transport: net,
            sleepMs: { try await delay.wait(ms: $0) }, onEvent: { await events.record($0) })
        await client.connectOnce()
        await delay.waitForPendingDelay(ms: SharedConstants.lanConnectMs)
        try await local.completeHandshake(fixture: fixture)
        await events.waitForState(.connected)
        #expect(await net.calls == ["lan"])
        #expect(await client.currentAddress == "lan")
        await client.disconnect()
    }

    @Test func failureReleasesRelayImmediately() async throws {
        let fixture = try MockHubFixture.loadDefault()
        var domain = try fixture.makeDomainRecord()
        domain.replaceAddresses(["stale", "relay"], lanFirst: true)
        let relay = ScriptedWebSocketConnection()
        let net = RouteSockets(["relay": relay])
        let events = RuntimeEventRecorder()
        let delay = ControllableDelayGate()
        let client = DomainClient(
            domain: domain, credential: credential, clientVersion: "1.0.0", transport: net,
            sleepMs: { try await delay.wait(ms: $0) }, onEvent: { await events.record($0) })
        await client.connectOnce()
        try await relay.completeHandshake(fixture: fixture)
        await events.waitForState(.connected)
        #expect(await net.calls == ["stale", "relay"])
        #expect(await client.currentAddress == "relay")
        await client.disconnect()
    }

    @Test func stalledLocalHandshakeLetsRelayConnectAfterTwoSeconds() async throws {
        let fixture = try MockHubFixture.loadDefault()
        var domain = try fixture.makeDomainRecord()
        domain.replaceAddresses(["lan", "relay"], lanFirst: true)
        let local = ScriptedWebSocketConnection()
        let relay = ScriptedWebSocketConnection()
        let net = RouteSockets(["lan": local, "relay": relay])
        let events = RuntimeEventRecorder()
        let delay = ControllableDelayGate()
        let client = DomainClient(
            domain: domain, credential: credential, clientVersion: "1.0.0", transport: net,
            sleepMs: { try await delay.wait(ms: $0) }, onEvent: { await events.record($0) })
        await client.connectOnce()
        local.yield(.opened)
        _ = try await local.nextRequest()
        await delay.waitForPendingDelay(ms: 2_000)
        #expect(await net.calls == ["lan"])
        await delay.resumeFirst(ms: 2_000)
        try await relay.completeHandshake(fixture: fixture)
        await events.waitForState(.connected)
        #expect(await client.currentAddress == "relay")
        await client.disconnect()
    }

    @Test func newLANPolicyKeepsTheRelayUntilHelloAndLetsTransfersFinish() async throws {
        let fixture = try MockHubFixture.loadDefault()
        var domain = try fixture.makeDomainRecord()
        domain.addresses = ["relay"]
        let pin = domain.fingerprint
        let local = ScriptedWebSocketConnection()
        let relay = ScriptedWebSocketConnection()
        let net = RouteSockets(["lan": local, "relay": relay])
        let events = RuntimeEventRecorder()
        let delay = ControllableDelayGate()
        let http = ScriptedHTTPTransport { request, address, fingerprint in
            #expect(fingerprint == pin)
            if request.path == "/healthz" {
                #expect(address == "lan")
                #expect(request.bearerToken == nil)
                return HTTPResponse(statusCode: 200, body: Data(#"{"status":"ok"}"#.utf8))
            }
            #expect(address == "relay")
            switch request.method {
            case "GET":
                try await delay.wait(ms: 1)
                return HTTPResponse(statusCode: 200, body: Data([42]))
            case "POST":
                try await delay.wait(ms: 2)
                return HTTPResponse(statusCode: 201, body: Data(#"{"upload":"a","offset":0,"max_bytes":42}"#.utf8))
            case "PATCH":
                let body = Data(#"{"name":"a","kind":"file","mime":"text/plain","ref":"a","size":1}"#.utf8)
                return HTTPResponse(statusCode: 200, body: body)
            default: throw ConnectionFailure.network("unexpected request")
            }
        }
        let client = DomainClient(
            domain: domain, credential: credential, clientVersion: "1.0.0", transport: net, httpTransport: http,
            sleepMs: { try await delay.wait(ms: $0) }, onEvent: { await events.record($0) })
        await client.connectOnce()
        try await relay.completeHandshake(fixture: fixture)
        await events.waitForState(.connected)
        domain.replaceAddresses(["lan", "relay"], lanFirst: true)
        await client.updateDomain(domain)
        let terminal = Task { await client.readTerminal("s1") { _ in } }
        let attach = try await relay.nextRequest()
        #expect(attach.method == "terminal/attach")
        let info = TerminalInfo(channel: 7, writable: true, cols: 120, rows: 30, controller: .none)
        relay.yield(.binary(try WireFrameCodec.rpcSuccess(id: attach.id, encodable: info)))
        try await client.typeLine("one", into: "s1")
        await client.checkLAN()
        var decoder = FrameDecoder()
        let typed = try #require(decoder.push(await relay.nextSentFrame()).0.first)
        #expect(typed.channel == 7 && typed.payload == Data("one".utf8))
        let enter = try #require(decoder.push(await relay.nextSentFrame()).0.first)
        #expect(enter.channel == 7 && enter.payload == Data("\r".utf8))
        #expect(await net.calls == ["relay"])
        terminal.cancel()
        let detach = try await relay.nextRequest()
        #expect(detach.method == "terminal/detach")
        relay.yield(.binary(WireFrameCodec.rpcSuccess(id: detach.id, result: .object([:]))))
        await terminal.value

        let route = try #require(try await client.fileTransferContext())
        let files = FileTransferClient(transport: http)
        async let download = files.download(
            ref: "a", address: route.address, bearerToken: route.bearerToken, pinnedFingerprint: pin)
        async let upload = files.upload(
            data: Data([1]), name: "a", mime: "text/plain", address: route.address,
            bearerToken: route.bearerToken, pinnedFingerprint: pin)
        await delay.waitForPendingDelay(ms: 1)
        await delay.waitForPendingDelay(ms: 2)
        async let prompt = client.callRaw(method: "session/prompt", timeoutMs: 0)
        let pending = try await relay.nextRequest()
        #expect(pending.method == "session/prompt")
        await client.checkLAN()
        #expect(await net.calls == ["relay"])
        relay.yield(.binary(WireFrameCodec.rpcSuccess(id: pending.id, result: .object([:]))))
        let receipt = try await prompt
        #expect(receipt == .object([:]))
        await delay.waitForPendingDelay(ms: SharedConstants.lanRecheckMs)
        await delay.resumeFirst(ms: SharedConstants.lanRecheckMs)
        local.yield(.opened)
        let initReq = try await local.nextRequest()
        #expect(initReq.method == "initialize")
        #expect(await client.currentAddress == "relay")
        #expect(await !relay.isClosed)
        local.yield(.binary(WireFrameCodec.rpcSuccess(id: initReq.id, result: try fixture.makeInitializeResultJSON())))
        let hello = try await local.nextRequest()
        local.yield(.binary(try WireFrameCodec.rpcSuccess(id: hello.id, encodable: fixture.hello)))
        await relay.waitUntilTerminated()
        #expect(await client.currentAddress == "lan")
        #expect(try await client.fileTransferContext()?.address == "lan")
        await delay.resumeFirst(ms: 1)
        await delay.resumeFirst(ms: 2)
        let (received, sent) = try await (download, upload)
        #expect(received.data == Data([42]))
        #expect(sent.ref == "a")
        #expect(await net.calls == ["relay", "lan"])
        #expect(await http.capturedRequests().count == 4)
        await client.disconnect()
    }
}
