// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct ClientSetNotifyPrefsResult: Codable, Hashable, Sendable {
    public var prefs: NotifyPrefs

    public init(prefs: NotifyPrefs) {
        self.prefs = prefs
    }

    private enum CodingKeys: String, CodingKey {
        case prefs
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.prefs = try c.decode(NotifyPrefs.self, forKey: .prefs)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.prefs, forKey: .prefs)
    }
}
