import Foundation

/// A paired Cove domain stored on this device.
///
/// Each domain points to one hub (identified by `id`, i.e. `hub_id`) with an ordered list of
/// addresses and a pinned certificate fingerprint. Credentials are stored separately in
/// ``CredentialStore`` so domain metadata never leaks tokens.
public struct DomainRecord: Identifiable, Hashable, Sendable, Codable {
    /// Stable hub identifier (`hub_id`).
    public let id: String
    /// Display name of the domain, refreshed from `domain` updates.
    public var name: String
    /// Ordered hub addresses (`host:port` or `https://host:port`), refreshed when hub announces changes.
    public var addresses: [String] {
        didSet {
            if let preferredAddress, !dialAddresses.contains(preferredAddress) { self.preferredAddress = nil }
        }
    }
    public private(set) var relayAddr: String?
    public private(set) var preferredAddress: String?

    public var dialAddresses: [String] {
        HubAddress.ordered(addresses, preferred: relayAddr == preferredAddress ? nil : preferredAddress)
    }

    mutating func remember(_ address: String) {
        let value = HubAddress.normalizeAddress(address)
        if dialAddresses.contains(value) { preferredAddress = value }
    }

    mutating func replaceAddresses(_ addrs: [String], relayAddr: String? = nil) {
        let next = HubAddress.ordered(addrs)
        if next.contains(where: { !Self.local($0) }) || (!next.isEmpty && addresses.allSatisfy(Self.local)) {
            self.relayAddr = relayAddr
            addresses = next
        }
    }

    private static func local(_ address: String) -> Bool {
        let host = HubAddress.httpsURL(address: address, path: "/")?.host?.lowercased() ?? ""
        return ["localhost", "localhost.", "[::1]", "::1"].contains(host) || host.hasPrefix("127.")
    }

    /// Pinned SPKI SHA-256 fingerprint of the hub's TLS certificate.
    public var fingerprint: Fingerprint {
        didSet { if fingerprint != oldValue { preferredAddress = nil } }
    }
    /// This client's row on the hub, learned from `_cove/hello`.
    public var clientID: String?
    /// Device identifier assigned to this iOS client within the domain ("this device").
    public var deviceID: String?

    public init(
        id: String,
        name: String,
        addresses: [String],
        relayAddr: String? = nil,
        fingerprint: Fingerprint,
        clientID: String? = nil,
        deviceID: String? = nil
    ) {
        self.id = id
        self.name = name
        self.relayAddr = relayAddr
        self.addresses = HubAddress.ordered(addresses)
        self.fingerprint = fingerprint
        self.clientID = clientID
        self.deviceID = deviceID
    }
}

/// Long-lived client bearer credential (`cvc_...`) for one domain.
///
/// The token value is redacted in descriptions so it never enters logs or crash reports.
public struct DomainCredential: Hashable, Sendable, Codable, CustomStringConvertible, CustomDebugStringConvertible {
    /// Bearer token sent exclusively in the `Authorization` HTTP/WSS header.
    public let token: String

    public init(token: String) {
        self.token = token
    }

    public var description: String { "DomainCredential(redacted)" }
    public var debugDescription: String { "DomainCredential(redacted)" }
}
