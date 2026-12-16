import CoveKit
import Foundation
import Testing

private actor StubInfoHTTPTransport: HTTPTransport {
    private enum Behavior {
        case fixed(Result<HTTPResponse, any Error>)
        case suspendUntilCancelled(throwWrappedError: Bool)
    }

    private var behaviors: [String: Behavior] = [:]
    private(set) var requestPaths: [String] = []
    private var arrivalContinuations: [String: CheckedContinuation<Void, Never>] = [:]
    private var arrivedAddresses: Set<String> = []

    func setResponse(_ result: Result<HTTPResponse, any Error>, for address: String) {
        behaviors[address] = .fixed(result)
    }

    func suspendUntilCancelled(for address: String, throwWrappedError: Bool = false) {
        arrivedAddresses.remove(address)
        behaviors[address] = .suspendUntilCancelled(throwWrappedError: throwWrappedError)
    }

    func waitForRequest(at address: String) async {
        if arrivedAddresses.contains(address) { return }
        await withCheckedContinuation { cont in
            arrivalContinuations[address] = cont
        }
    }

    func send(_ request: HTTPRequest, address: String, pinnedFingerprint: Fingerprint) async throws -> HTTPResponse {
        requestPaths.append("\(address)\(request.path)")
        arrivedAddresses.insert(address)
        arrivalContinuations.removeValue(forKey: address)?.resume()
        switch behaviors[address] {
        case .fixed(let result):
            return try result.get()
        case .suspendUntilCancelled(let throwWrappedError):
            let stream = AsyncStream<Void> { _ in }
            for await _ in stream {}
            if throwWrappedError {
                throw HubAuthError.unreachable("cancelled")
            }
            throw CancellationError()
        case nil:
            throw HubAuthError.unreachable("no stub for \(address)")
        }
    }
}

private struct IdleWebSocketTransport: WebSocketTransport {
    func connect(
        url: URL,
        bearerToken: String,
        pinnedFingerprint: Fingerprint
    ) async throws -> any WebSocketConnection {
        throw HubAuthError.unreachable("unused in test")
    }
}

private func infoResponse(
    hubID: String = "hub-a",
    domainName: String = "Workshop",
    minIOS: String = "0.1.0",
    latestIOS: String? = nil
) throws -> HTTPResponse {
    let info = AuthInfo(
        hubID: hubID,
        domainName: domainName,
        hubVersion: latestIOS ?? "0.1.0",
        api: AuthInfo.Api(min: 1, max: 1),
        minClient: AuthInfo.MinClient(desktop: "0.1.0", ios: minIOS),
        latestClient: latestIOS.map { LatestClient(ios: LatestClient.Ios(version: $0)) },
        setupDone: true
    )
    return HTTPResponse(statusCode: 200, body: try JSONEncoder().encode(info))
}

@Suite("AppUpdate")
struct AppUpdateTests {
    @Test("AppDistribution parses CoveDistribution values and disables source or reserved builds")
    func distributionParsing() {
        #expect(AppDistribution(infoValue: "testflight") == .testflight)
        #expect(AppDistribution(infoValue: " TestFlight \n") == .testflight)
        #expect(AppDistribution(infoValue: "appstore") == .appstore)
        #expect(AppDistribution(infoValue: "") == nil)
        #expect(AppDistribution(infoValue: "$(COVE_DISTRIBUTION)") == nil)
        #expect(AppDistribution(infoValue: "enterprise") == nil)
        #expect(AppDistribution(infoValue: nil) == nil)
        #expect(AppDistribution.testflight.supportsInAppUpdate == true)
        #expect(AppDistribution.appstore.supportsInAppUpdate == false)
        #expect(AppUpdateURL.testFlight?.absoluteString == "itms-beta://")
        #expect(AppUpdateURL.testFlightAppStore?.scheme == "https")
    }

    @Test("evaluate returns none for source and reserved distributions regardless of hubs")
    func evaluateNonTestFlight() {
        let sources = [AppUpdateSource(latestIOSVersion: "9.9.9", outdated: true)]
        #expect(AppUpdate.evaluate(installedVersion: "0.1.0", distribution: nil, sources: sources) == .none)
        #expect(AppUpdate.evaluate(installedVersion: "0.1.0", distribution: .appstore, sources: sources) == .none)
    }

    @Test("evaluate picks highest newer version across domains and escalates when any domain is outdated")
    func evaluateTestFlight() {
        #expect(
            AppUpdate.evaluate(
                installedVersion: "0.2.0",
                distribution: .testflight,
                sources: [
                    AppUpdateSource(latestIOSVersion: "0.1.9", outdated: false),
                    AppUpdateSource(latestIOSVersion: "0.2.0", outdated: false),
                    AppUpdateSource(latestIOSVersion: nil, outdated: false),
                ]
            ) == .none
        )

        #expect(
            AppUpdate.evaluate(
                installedVersion: "0.2.0",
                distribution: .testflight,
                sources: [
                    AppUpdateSource(latestIOSVersion: "0.2.1", outdated: false),
                    AppUpdateSource(latestIOSVersion: "0.10.0", outdated: false),
                    AppUpdateSource(latestIOSVersion: "0.3.0", outdated: false),
                ]
            ) == .available(version: "0.10.0")
        )

        #expect(
            AppUpdate.evaluate(
                installedVersion: "0.2.0-beta.1",
                distribution: .testflight,
                sources: [AppUpdateSource(latestIOSVersion: "0.2.0", outdated: false)]
            ) == .available(version: "0.2.0")
        )

        #expect(
            AppUpdate.evaluate(
                installedVersion: "0.2.0",
                distribution: .testflight,
                sources: [
                    AppUpdateSource(latestIOSVersion: "0.3.0", outdated: false),
                    AppUpdateSource(latestIOSVersion: nil, outdated: true),
                ]
            ) == .required
        )
    }

    @Test("observable AppUpdate tracks domain updates, outdated overrides, and removals")
    @MainActor
    func observableTransitions() {
        let model = AppUpdate(installedVersion: "0.1.3", distribution: .testflight)
        #expect(model.state == .none)
        #expect(model.state.showsAboutAction == false)
        #expect(model.state.showsSettingsDot == false)

        model.observe(domainID: "a", latestIOSVersion: "0.1.4", outdated: false)
        #expect(model.state == .available(version: "0.1.4"))
        #expect(model.state.showsAboutAction == true)
        #expect(model.state.showsSettingsDot == false)

        model.observe(domainID: "b", latestIOSVersion: "0.1.6", outdated: false)
        #expect(model.state == .available(version: "0.1.6"))

        model.setOutdated(true, for: "a")
        #expect(model.state == .required)
        #expect(model.state.showsAboutAction == true)
        #expect(model.state.showsSettingsDot == true)

        model.remove(domainID: "a")
        #expect(model.state == .available(version: "0.1.6"))
        #expect(model.state.showsSettingsDot == false)

        model.remove(domainID: "b")
        #expect(model.state == .none)
    }

    @Test("AuthInfo decodes with and without latest_client")
    func authInfoDecoding() throws {
        let withoutField = """
            {
              "hub_id": "h1",
              "domain_name": "Home",
              "hub_version": "0.1.3",
              "api": { "min": 1, "max": 1 },
              "min_client": { "desktop": "0.1.0", "ios": "0.1.0" },
              "setup_done": true
            }
            """
        let decodedWithout = try JSONDecoder().decode(AuthInfo.self, from: Data(withoutField.utf8))
        #expect(decodedWithout.latestClient == nil)

        let withField = """
            {
              "hub_id": "h1",
              "domain_name": "Home",
              "hub_version": "0.1.5",
              "api": { "min": 1, "max": 1 },
              "min_client": { "desktop": "0.1.0", "ios": "0.1.0" },
              "latest_client": { "ios": { "version": "0.1.5" } },
              "setup_done": true
            }
            """
        let decodedWith = try JSONDecoder().decode(AuthInfo.self, from: Data(withField.utf8))
        #expect(decodedWith.latestClient?.ios?.version == "0.1.5")
        #expect(decodedWith.latestClient?.desktop == nil)
    }

    @Test("AppCoordinator discovers iOS updates only on TestFlight builds and clears removed domains")
    @MainActor
    func coordinatorDiscovery() async throws {
        let fingerprint = try #require(
            Fingerprint(strictBase64: Data(repeating: 0x22, count: 32).base64EncodedString()))
        let recordA = DomainRecord(
            id: "hub-a", name: "Workshop", addresses: ["a.local:47600"], fingerprint: fingerprint)
        let recordB = DomainRecord(id: "hub-b", name: "Lab", addresses: ["b.local:47600"], fingerprint: fingerprint)

        // Source build (distribution == nil) makes no /auth/info requests.
        let sourceHTTP = StubInfoHTTPTransport()
        let sourceCoord = AppCoordinator(
            credentialStore: InMemoryCredentialStore(),
            wsTransport: IdleWebSocketTransport(),
            httpTransport: sourceHTTP,
            clientVersion: "0.1.3",
            distribution: nil
        )
        await sourceCoord.attachDomain(recordA, credential: nil, connect: false)
        await sourceCoord.checkForAppUpdates()
        #expect(await sourceHTTP.requestPaths.isEmpty)
        #expect(sourceCoord.appUpdate.state == .none)

        // TestFlight build queries /auth/info across domains, picks highest newer version, detects outdated, and clears on leave.
        let tfHTTP = StubInfoHTTPTransport()
        await tfHTTP.setResponse(.success(try infoResponse(hubID: "hub-a", latestIOS: "0.1.5")), for: "a.local:47600")
        await tfHTTP.setResponse(.success(try infoResponse(hubID: "hub-b", latestIOS: "0.2.0")), for: "b.local:47600")
        let tfCoord = AppCoordinator(
            credentialStore: InMemoryCredentialStore(),
            wsTransport: IdleWebSocketTransport(),
            httpTransport: tfHTTP,
            clientVersion: "0.1.3",
            distribution: .testflight
        )
        await tfCoord.attachDomain(recordA, credential: nil, connect: false)
        await tfCoord.attachDomain(recordB, credential: nil, connect: false)
        await tfCoord.checkForAppUpdates()
        #expect(tfCoord.appUpdate.state == .available(version: "0.2.0"))

        // If hub-b becomes unreachable during a refresh, its stale offer is discarded and hub-a remains.
        await tfHTTP.setResponse(.failure(HubAuthError.unreachable("down")), for: "b.local:47600")
        await tfCoord.checkForAppUpdates()
        #expect(tfCoord.appUpdate.state == .available(version: "0.1.5"))

        // If hub-a raises min_client.ios above installed version, state escalates to required.
        await tfHTTP.setResponse(
            .success(try infoResponse(hubID: "hub-a", minIOS: "0.2.0", latestIOS: "0.2.0")),
            for: "a.local:47600"
        )
        await tfCoord.refreshAppUpdate(for: "hub-a")
        #expect(tfCoord.appUpdate.state == .required)

        // Leaving hub-a drops its requirement cleanly.
        _ = await tfCoord.leaveDomain(domainID: "hub-a")
        #expect(tfCoord.appUpdate.state == .none)

        // Requesting the update screen flips wantsAppUpdate for RootView.
        #expect(tfCoord.wantsAppUpdate == false)
        tfCoord.requestAppUpdate()
        #expect(tfCoord.wantsAppUpdate == true)
    }

    @Test("cancelling an in-flight update refresh keeps previously discovered offers intact")
    @MainActor
    func cancelledRefreshPreservesOffer() async throws {
        let fingerprint = try #require(
            Fingerprint(strictBase64: Data(repeating: 0x33, count: 32).base64EncodedString()))
        let record = DomainRecord(id: "hub-a", name: "Workshop", addresses: ["a.local:47600"], fingerprint: fingerprint)
        let http = StubInfoHTTPTransport()
        await http.setResponse(.success(try infoResponse(hubID: "hub-a", latestIOS: "0.1.5")), for: "a.local:47600")

        let coord = AppCoordinator(
            credentialStore: InMemoryCredentialStore(),
            wsTransport: IdleWebSocketTransport(),
            httpTransport: http,
            clientVersion: "0.1.3",
            distribution: .testflight
        )
        await coord.attachDomain(record, credential: nil, connect: false)
        await coord.checkForAppUpdates()
        #expect(coord.appUpdate.state == .available(version: "0.1.5"))

        // 1. CancellationError path (firstRoute / Swift cancellation) must not clear the offer.
        await http.suspendUntilCancelled(for: "a.local:47600", throwWrappedError: false)
        let firstTask = Task { await coord.checkForAppUpdates() }
        await http.waitForRequest(at: "a.local:47600")
        firstTask.cancel()
        await firstTask.value
        #expect(coord.appUpdate.state == .available(version: "0.1.5"))

        // 2. Wrapped network cancellation (URLSessionHTTPTransport cancelling into HubAuthError.unreachable) must also keep it.
        await http.suspendUntilCancelled(for: "a.local:47600", throwWrappedError: true)
        let secondTask = Task { await coord.checkForAppUpdates() }
        await http.waitForRequest(at: "a.local:47600")
        secondTask.cancel()
        await secondTask.value
        #expect(coord.appUpdate.state == .available(version: "0.1.5"))
    }

    @Test("ComposerBlock offers Update App only for appOutdated")
    func composerBlockAction() {
        #expect(ComposerBlock.appOutdated.canUpdateApp == true)
        #expect(ComposerBlock.appOutdated.canRetry == false)
        #expect(ComposerBlock.hubUnreachable.canUpdateApp == false)
        #expect(ComposerBlock.hubOutdated.canUpdateApp == false)
        #expect(ComposerBlock.deviceOffline(machine: "Mac").canUpdateApp == false)
    }
}
