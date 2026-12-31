import AgentBridgeKit
import Foundation
import Testing

@testable import CoveKit

@Suite("Connection & Policy")
struct ConnectionTests {
    @Test func backoffPolicyCapsAndRespectsJitter() {
        let policy = BackoffPolicy(initialDelayMs: 500, maxDelayMs: 5_000, multiplier: 2.0)
        #expect(policy.delayMs(attempt: 1, jitterFactor: 0.0) == 500)
        #expect(policy.delayMs(attempt: 2, jitterFactor: 0.0) == 1_000)
        #expect(policy.delayMs(attempt: 3, jitterFactor: 0.0) == 2_000)
        #expect(policy.delayMs(attempt: 4, jitterFactor: 0.0) == 4_000)
        #expect(policy.delayMs(attempt: 5, jitterFactor: 0.0) == 5_000)
        #expect(policy.delayMs(attempt: 10, jitterFactor: 0.0) == 5_000)
        #expect(policy.delayMs(attempt: 5, jitterFactor: 1.0) == 4_000)
    }

    @Test func addressOrderDeduplicatesAndStartsWithTheSavedValue() throws {
        var domain = try MockHubFixture.loadDefault().makeDomainRecord()
        domain.addresses = ["lan.local:47600/", "tailnet.ts.net:47600", "lan.local:47600"]
        #expect(domain.dialAddresses == ["lan.local:47600", "tailnet.ts.net:47600"])
        domain.remember("tailnet.ts.net:47600")
        #expect(domain.dialAddresses == ["tailnet.ts.net:47600", "lan.local:47600"])
        domain.addresses = ["new.local:47600", "tailnet.ts.net:47600"]
        #expect(domain.dialAddresses.first == "tailnet.ts.net:47600")
        domain.addresses = ["migrated.local:47600"]
        #expect(domain.preferredAddress == nil)
        domain.remember("tailnet.ts.net:47600")
        #expect(domain.preferredAddress == nil)
        domain.remember("migrated.local:47600")
        domain.fingerprint = try #require(Fingerprint(digest: Data(repeating: 12, count: 32)))
        #expect(domain.preferredAddress == nil)
    }

    @Test func pairedDomainLearnsRelayWithoutChangingItsKey() throws {
        var domain = try MockHubFixture.loadDefault().makeDomainRecord()
        let addresses = ["lan.local:47600", "relay.example:443"]
        domain.replaceAddresses(addresses)
        domain.remember(addresses[1])
        let old = try JSONDecoder().decode(DomainRecord.self, from: JSONEncoder().encode(domain))
        #expect(old.relayAddr == nil)
        domain.replaceAddresses(addresses, relayAddr: addresses[1])
        let saved = try JSONDecoder().decode(DomainRecord.self, from: JSONEncoder().encode(domain))
        domain.replaceAddresses(["127.0.0.1:47600", "[::1]:47600"])
        #expect(domain == saved)
        #expect(saved.dialAddresses == addresses)
        #expect(saved.fingerprint == old.fingerprint)
        #expect(saved.preferredAddress == addresses[1])
        let target = ConnectTarget(
            hubID: saved.id, addrs: addresses, relayAddr: addresses[1],
            fingerprint: Data(repeating: 3, count: 32).base64EncodedString())
        #expect(ConnectLink.parse(ConnectLink.format(target)) == .valid(target))
    }

    @Test func hubURLsRejectPlaintext() {
        #expect(
            HubAddress.webSocketURL(address: "studio.local:47600")?.absoluteString == "wss://studio.local:47600/abp"
        )
        #expect(
            HubAddress.httpsURL(address: "https://studio.local:47600/", path: "/auth/info")?.absoluteString
                == "https://studio.local:47600/auth/info")
        #expect(HubAddress.webSocketURL(address: "http://studio.local:47600") == nil)
        #expect(HubAddress.httpsURL(address: "ws://studio.local:47600", path: "/auth/info") == nil)
    }

    @Test func closingDispositionsMatchContract() {
        #expect(dispositionForClosing(.credentialRevoked) == .removeDomain)
        #expect(dispositionForClosing(.hubRestarting) == .reconnect)
        #expect(dispositionForClosing(ClosingReason(rawValue: "future_reason")) == .reconnect)
    }

    @Test func httpRequestRedactsBearerTokenInDescriptions() {
        let secret = "cvc_top_secret_bearer_token"
        let request = HTTPRequest(method: "GET", path: "/abp", bearerToken: secret)
        #expect(!request.description.contains(secret))
        #expect(!request.debugDescription.contains(secret))
        #expect(request.description.contains("<redacted>"))
    }

    @Test func coveRPCErrorDecodesStructuredFieldsFromRPCAndHTTP() throws {
        let outdated = CoveRPCError(
            rpcError: RPCError(
                code: -32_007,
                message: "Client outdated",
                data: .object([
                    "name": .string("client_outdated"),
                    "retryable": .bool(false),
                    "min_version": .string("0.2.0"),
                ])
            )
        )
        #expect(outdated.name == "client_outdated")
        #expect(outdated.matches(.clientOutdated))
        #expect(outdated.minClientVersion == "0.2.0")
        #expect(!outdated.isRetryable)

        let unsupported = CoveRPCError(
            rpcError: RPCError(
                code: -32_007,
                message: "Unsupported API",
                data: .object([
                    "name": .string("unsupported_version"),
                    "api": .array([.number(2)]),
                ])
            )
        )
        #expect(unsupported.matches(.unsupportedVersion))
        #expect(unsupported.supportedAPIVersions == [2])

        let httpBody = Data(#"{"error":{"name":"rate_limited","retryable":true,"retry_after_s":45}}"#.utf8)
        let httpError = CoveRPCError.fromHTTPBody(httpBody, statusCode: 429)
        #expect(httpError.matches(.rateLimited))
        #expect(httpError.isRetryable)
        #expect(httpError.retryAfterSeconds == 45)
    }
}
