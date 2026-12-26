// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct PluginOffer: Codable, Hashable, Sendable {
    /// Its folder in the package; empty for the package itself.
    public var path: String
    public var icon: String?
    public var manifest: PluginManifest

    public init(path: String, icon: String? = nil, manifest: PluginManifest) {
        self.path = path
        self.icon = icon
        self.manifest = manifest
    }

    private enum CodingKeys: String, CodingKey {
        case path
        case icon
        case manifest
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.path = try c.decode(String.self, forKey: .path)
        self.icon = try c.decodeIfPresent(String.self, forKey: .icon)
        self.manifest = try c.decode(PluginManifest.self, forKey: .manifest)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.path, forKey: .path)
        try c.encodeIfPresent(self.icon, forKey: .icon)
        try c.encode(self.manifest, forKey: .manifest)
    }
}
