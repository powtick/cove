import AgentBridgeKit

/// Shared protocol constants and version identifiers for CoveKit.
public enum CoveKit {
    /// The ABP protocol version this client speaks.
    public static let protocolVersion = AgentBridgeKit.protocolVersion
    /// The `_cove/*` API versions this client speaks.
    public static let supportedCoveAPIVersions: [Int] = [CoveAPI.version]
}
