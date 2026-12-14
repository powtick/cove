import Foundation
import Testing

@testable import CoveKit

@Suite("Domains & Credentials")
struct DomainsTests {
    private static let sampleDigest = Data((0..<32).map(UInt8.init))

    @Test func fingerprintParsesCanonicalHexAndColonFormats() throws {
        let canonical = try #require(Fingerprint(digest: Self.sampleDigest))
        let fromBase64 = try #require(Fingerprint(strictBase64: canonical.base64))
        let fromPinnedKey = try #require(Fingerprint(parsing: canonical.pinnedPublicKey))
        let fromPrefixedHex = try #require(Fingerprint(parsing: "sha256:\(canonical.hex)"))
        let colonHex = stride(from: 0, to: canonical.hex.count, by: 2).map { index in
            let start = canonical.hex.index(canonical.hex.startIndex, offsetBy: index)
            let end = canonical.hex.index(start, offsetBy: 2)
            return String(canonical.hex[start..<end])
        }.joined(separator: ":")
        let fromColon = try #require(Fingerprint(parsing: colonHex.uppercased()))

        #expect(fromBase64.matches(canonical))
        #expect(fromPinnedKey.matches(canonical))
        #expect(fromPrefixedHex.matches(canonical))
        #expect(fromColon.matches(canonical))
        #expect(Fingerprint(strictBase64: canonical.pinnedPublicKey) == nil)

        var altered = Self.sampleDigest
        altered[0] ^= 0xFF
        let different = try #require(Fingerprint(digest: altered))
        #expect(!canonical.matches(different))

        #expect(Fingerprint(parsing: "sha256//not-valid") == nil)
        #expect(Fingerprint(parsing: "deadbeef") == nil)
    }

    @Test func pureSHA256MatchesNISTVectorsAndPlatformHash() throws {
        let empty = try #require(Fingerprint(digest: PureSHA256.hash(Data())))
        #expect(empty.hex == "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855")

        let abc = try #require(Fingerprint(digest: PureSHA256.hash(Data("abc".utf8))))
        #expect(abc.hex == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")

        let twoBlock = Data("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq".utf8)
        let twoBlockPure = try #require(Fingerprint(digest: PureSHA256.hash(twoBlock)))
        #expect(twoBlockPure.hex == "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1")
        #expect(twoBlockPure.matches(Fingerprint.fromSPKI(twoBlock)))
    }

    @Test func fingerprintExtractsSPKIFromX509CertificateDER() throws {
        // Construct a minimal valid DER X.509 certificate structure:
        // Certificate ::= SEQUENCE { tbsCertificate, signatureAlgorithm, signatureValue }
        // tbsCertificate ::= SEQUENCE { [0] v3, serial, sigAlg, issuer, validity, subject, spki }
        let rawEd25519Key = Data(repeating: 0xAB, count: 32)
        let spki = Fingerprint.spkiDER(algorithm: .ed25519, rawKeyBytes: rawEd25519Key)

        let version = derElement(tag: 0xA0, body: Data([0x02, 0x01, 0x02]))
        let serial = derElement(tag: 0x02, body: Data([0x01]))
        let sigAlg = derElement(tag: 0x30, body: Data([0x05, 0x00]))
        let issuer = derElement(tag: 0x30, body: Data())
        let validity = derElement(tag: 0x30, body: Data())
        let subject = derElement(tag: 0x30, body: Data())

        var tbsBody = Data()
        tbsBody.append(version)
        tbsBody.append(serial)
        tbsBody.append(sigAlg)
        tbsBody.append(issuer)
        tbsBody.append(validity)
        tbsBody.append(subject)
        tbsBody.append(spki)

        let tbs = derElement(tag: 0x30, body: tbsBody)
        var certBody = Data()
        certBody.append(tbs)
        certBody.append(sigAlg)
        certBody.append(derElement(tag: 0x03, body: Data([0x00, 0x01])))
        let certDER = derElement(tag: 0x30, body: certBody)

        let extracted = try #require(Fingerprint.extractSPKI(fromCertificateDER: certDER))
        #expect(extracted == spki)

        let fromCert = try #require(Fingerprint.fromCertificateDER(certDER))
        #expect(fromCert == Fingerprint.fromSPKI(spki))
    }

    @Test func connectLinkParsesVersionedLinksAndRoundTrips() throws {
        let fp = try #require(Fingerprint(digest: Self.sampleDigest))
        let target = ConnectTarget(
            hubID: "hub-1",
            addrs: ["studio.local:47600", "100.64.0.2:47600"],
            fingerprint: fp.base64
        )
        let formatted = ConnectLink.format(target)
        #expect(formatted.hasPrefix("cove://connect?v=1&"))
        #expect(ConnectLink.parse(formatted) == .valid(target))

        // The one-time code rides in the link and round-trips; an empty code is a damaged link.
        let pairingTarget = ConnectTarget(
            hubID: "hub-1",
            addrs: ["studio.local:47600"],
            fingerprint: fp.base64,
            code: "cvt_one_time"
        )
        let pairingLink = ConnectLink.format(pairingTarget)
        #expect(pairingLink.hasSuffix("&code=cvt_one_time"))
        #expect(ConnectLink.parse(pairingLink) == .valid(pairingTarget))
        #expect(ConnectLink.parse("\(formatted)&code=") == .invalid)

        // Unknown query parameters are ignored for forward compatibility without raising `v`.
        #expect(ConnectLink.parse("\(formatted)&invite=cvt_future&extra=1") == .valid(target))

        // Version newer than 1 signals app update needed.
        #expect(
            ConnectLink.parse("cove://connect?v=2&hub=hub-1&fp=\(fp.base64)&addr=studio.local:47600") == .newer
        )

        // Malformed or missing required fields return `.invalid`.
        #expect(ConnectLink.parse("cove://connect?v=0&hub=hub-1&fp=\(fp.base64)&addr=a:1") == .invalid)
        #expect(ConnectLink.parse("cove://connect?hub=hub-1&fp=\(fp.base64)&addr=a:1") == .invalid)
        #expect(ConnectLink.parse("cove://connect?v=1&hub=hub-1&fp=not-base64&addr=a:1") == .invalid)
        #expect(ConnectLink.parse("cove://connect?v=1&hub=hub-1&fp=\(fp.base64)") == .invalid)
        #expect(ConnectLink.parse("https://example.com") == .invalid)
    }

    @Test func domainCredentialRedactsTokenInDescriptions() {
        let secret = "cvc_super_secret_token_value"
        let cred = DomainCredential(token: secret)
        #expect(!cred.description.contains(secret))
        #expect(!cred.debugDescription.contains(secret))
    }

    @Test func domainStoreRemovesRevokedDomainAndLeaveCleanup() async throws {
        let fp = try #require(Fingerprint(digest: Self.sampleDigest))
        let credStore = InMemoryCredentialStore()
        let cache = InMemoryDomainCacheStore()
        let config = LocalConfigStore.inMemory()
        let store = DomainStore(credentials: credStore, cache: cache, configStore: config)

        let record = DomainRecord(
            id: "hub-1",
            name: "Workshop",
            addresses: ["studio.local:47600"],
            fingerprint: fp,
            clientID: "cli-1",
            deviceID: "dev-1"
        )
        try await store.upsert(record, credential: DomainCredential(token: "cvc_initial"))
        await cache.saveTopicValue(
            .object(["name": .string("Workshop")]), for: TopicKey(topic: .domain), hubID: "hub-1")
        _ = await config.update { prefs in
            prefs.drafts["hub-1::s1"] = "unsent draft"
            prefs.drafts["hub-2::s1"] = "other domain draft"
        }

        // Update addresses dynamically from hub announcement.
        _ = try await store.updateHubMetadata(domainID: "hub-1", name: "Lab", addresses: ["lab.local:47600/"])
        let updated = try #require(try await store.domain(id: "hub-1"))
        #expect(updated.name == "Lab")
        #expect(updated.addresses == ["lab.local:47600"])

        // credential_revoked: remove credential, domain record, cache, and drafts; the domain is gone.
        try await store.upsert(updated, credential: DomainCredential(token: "cvc_reauth"))
        try await store.applyCredentialRevoked(domainID: "hub-1")
        #expect(try await store.credential(for: "hub-1") == nil)
        #expect(try await store.domain(id: "hub-1") == nil)
        #expect(await cache.loadPartition(hubID: "hub-1").topicValues.isEmpty)
        let prefsAfterRevoke = await config.load()
        #expect(prefsAfterRevoke.drafts["hub-1::s1"] == nil)
        #expect(prefsAfterRevoke.drafts["hub-2::s1"] == "other domain draft")

        // Explicit local leave: remove domain record, credential, cache, and drafts.
        try await store.upsert(updated, credential: DomainCredential(token: "cvc_again"))
        try await store.leaveDomain(domainID: "hub-1")
        #expect(try await store.domain(id: "hub-1") == nil)
        #expect(await cache.loadPartition(hubID: "hub-1").topicValues.isEmpty)
    }

    @Test func localConfigStorePersistsAndClearsPerDomainState() async {
        let config = LocalConfigStore.inMemory()

        _ = await config.update { prefs in
            prefs.appearance = .dark
            prefs.language = .en
            prefs.selectedDomainID = "hub-a"
            prefs.drafts["hub-a::s1"] = "hello"
            prefs.drafts["hub-b::s1"] = "keep me"
        }

        await config.clearDrafts(domainID: "hub-a")
        let after = await config.load()
        #expect(after.appearance == .dark)
        #expect(after.selectedDomainID == nil)
        #expect(after.drafts["hub-a::s1"] == nil)
        #expect(after.drafts["hub-b::s1"] == "keep me")
    }

    @Test func hubAuthClientProbesChecksCompatibilityAndRejectsHubMismatch() async throws {
        let fp = try #require(Fingerprint(digest: Self.sampleDigest))
        let target = ConnectTarget(
            hubID: "hub-1",
            addrs: ["down.local:47600", "ok.local:47600"],
            fingerprint: fp.base64
        )

        let info = AuthInfo(
            hubID: "hub-1",
            domainName: "Workshop",
            hubVersion: "0.1.0",
            api: AuthInfo.Api(min: CoveAPI.version, max: CoveAPI.version),
            minClient: AuthInfo.MinClient(desktop: "0.1.0", ios: "0.1.0"),
            setupDone: true
        )
        let infoBody = try JSONEncoder().encode(info)

        let transport = FakeHTTPTransport { _, address in
            if address == "down.local:47600" {
                throw ConnectionFailure.network("unreachable")
            }
            return HTTPResponse(statusCode: 200, body: infoBody)
        }
        let client = HubAuthClient(transport: transport)

        let probe = try await client.probe(target: target, clientVersion: "0.1.0")
        #expect(probe == .compatible(address: "ok.local:47600", info: info))

        let outdated = try await client.probe(target: target, clientVersion: "0.0.9")
        #expect(outdated == .clientOutdated(minVersion: "0.1.0", info: info))

        let prereleaseOutdated = try await client.probe(target: target, clientVersion: "0.1.0-beta.1")
        #expect(prereleaseOutdated == .clientOutdated(minVersion: "0.1.0", info: info))

        let buildMetaCompatible = try await client.probe(target: target, clientVersion: "0.1.0+build.7")
        #expect(buildMetaCompatible == .compatible(address: "ok.local:47600", info: info))

        let newerClient = HubAuthClient(transport: transport, supportedAPIVersions: [CoveAPI.version + 1])
        let hubOld = try await newerClient.probe(target: target, clientVersion: "0.2.0")
        #expect(hubOld == .hubOutdated(info: info))

        let setupIncomplete = AuthInfo(
            hubID: "hub-1",
            domainName: "",
            hubVersion: "0.1.0",
            api: AuthInfo.Api(min: CoveAPI.version, max: CoveAPI.version),
            minClient: AuthInfo.MinClient(desktop: "0.1.0", ios: "0.1.0"),
            setupDone: false
        )
        let setupTransport = FakeHTTPTransport { _, _ in
            HTTPResponse(statusCode: 200, body: try JSONEncoder().encode(setupIncomplete))
        }
        let setupProbe = try await HubAuthClient(transport: setupTransport)
            .probe(target: target, clientVersion: "0.1.0")
        #expect(setupProbe == .setupIncomplete(info: setupIncomplete))

        let wrongTarget = ConnectTarget(hubID: "other-hub", addrs: ["ok.local:47600"], fingerprint: fp.base64)
        let mismatch = try await client.probe(target: wrongTarget, clientVersion: "0.1.0")
        #expect(mismatch == .hubIDMismatch(expected: "other-hub", actual: "hub-1"))
    }

    @Test func hubAuthClientChecksThePinBeforePostingTheCodeOnlyOnce() async throws {
        let fp = try #require(Fingerprint(digest: Self.sampleDigest))
        let target = ConnectTarget(
            hubID: "hub-1",
            addrs: ["stale-lan.local:47600", "tailnet.ts.net:47600"],
            fingerprint: fp.base64,
            code: "cvt_one_time"
        )
        let responseBody = try JSONEncoder().encode(
            PostAuthPairResponse(credential: "cvc_paired", clientID: "cli-1", deviceID: "dev-1")
        )
        let recorded = RecordedRequests()
        let infoBody = try JSONEncoder().encode(
            AuthInfo(
                hubID: target.hubID, domainName: "Workshop", hubVersion: "0.1.0",
                api: .init(min: CoveAPI.version, max: CoveAPI.version),
                minClient: .init(desktop: "0.1.0", ios: "0.1.0"), setupDone: true))

        let transport = FakeHTTPTransport { request, address in
            await recorded.append((request, address))
            if address == "stale-lan.local:47600" {
                throw ConnectionFailure.fingerprintMismatch
            }
            return HTTPResponse(statusCode: 200, body: request.path == "/auth/info" ? infoBody : responseBody)
        }
        let client = HubAuthClient(transport: transport)
        guard case .compatible(let address, _) = try await client.probe(target: target, clientVersion: "0.1.0") else {
            Issue.record("Expected a compatible route")
            return
        }
        let res = try await client.pair(
            address: address, fingerprint: fp,
            request: PostAuthPairRequest(
                code: "cvt_one_time",
                client: CoveClientInfo(
                    kind: .ios,
                    appVersion: "0.1.0",
                    deviceName: "iPhone",
                    platform: .ios,
                    osVersion: "26.0"
                )
            )
        )
        #expect(res.credential == "cvc_paired")
        #expect(res.clientID == "cli-1")
        #expect(res.deviceID == "dev-1")
        let calls = await recorded.items()
        let writes = calls.filter { $0.request.method == "POST" }
        #expect(writes.map(\.address) == ["tailnet.ts.net:47600"])
        #expect(writes.first?.request.path == "/auth/pair")
        #expect(calls.allSatisfy { $0.request.bearerToken == nil })
        #expect(calls.filter { $0.request.method == "GET" }.allSatisfy { $0.request.body == nil })
    }

    private func derElement(tag: UInt8, body: Data) -> Data {
        var out = Data([tag])
        let len = body.count
        if len < 0x80 {
            out.append(UInt8(len))
        } else {
            var lengthBytes: [UInt8] = []
            var remaining = len
            while remaining > 0 {
                lengthBytes.insert(UInt8(remaining & 0xFF), at: 0)
                remaining >>= 8
            }
            out.append(0x80 | UInt8(lengthBytes.count))
            out.append(contentsOf: lengthBytes)
        }
        out.append(body)
        return out
    }
}

private actor RecordedRequests {
    private var entries: [(request: HTTPRequest, address: String)] = []

    func append(_ entry: (request: HTTPRequest, address: String)) {
        entries.append(entry)
    }

    func items() -> [(request: HTTPRequest, address: String)] {
        entries
    }
}

private struct FakeHTTPTransport: HTTPTransport {
    let handler: @Sendable (HTTPRequest, String) async throws -> HTTPResponse

    func send(
        _ request: HTTPRequest,
        address: String,
        pinnedFingerprint: Fingerprint
    ) async throws -> HTTPResponse {
        try await handler(request, address)
    }
}
