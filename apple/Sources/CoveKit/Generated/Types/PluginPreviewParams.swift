// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PluginPreviewParams: Codable, Hashable, Sendable {
    /// The uploaded `.tar.gz`: its `ref`.
    public var package: String

    public init(package: String) {
        self.package = package
    }

    private enum CodingKeys: String, CodingKey {
        case package
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.package = try c.decode(String.self, forKey: .package)
        if self.package.utf16.count < 1 { throw schemaViolation("package must have at least 1 characters", at: c.codingPath + [CodingKeys.package]) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.package, forKey: .package)
    }
}
