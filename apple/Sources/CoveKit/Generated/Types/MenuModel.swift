// @generated for CoveKit by ABP Swift codegen. Do not edit.
// swift-format-ignore-file

import AgentBridgeKit
import Foundation

public struct MenuModel: Codable, Hashable, Sendable {
    public var name: String
    public var efforts: [String]
    public var defaultEffort: String?
    public var imageInput: Bool

    public init(name: String, efforts: [String], defaultEffort: String?, imageInput: Bool) {
        self.name = name
        self.efforts = efforts
        self.defaultEffort = defaultEffort
        self.imageInput = imageInput
    }

    private enum CodingKeys: String, CodingKey {
        case name
        case efforts
        case defaultEffort = "default_effort"
        case imageInput = "image_input"
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.name = try c.decode(String.self, forKey: .name)
        self.efforts = try c.decode([String].self, forKey: .efforts)
        self.defaultEffort = try c.decodeNullable(String.self, forKey: .defaultEffort)
        self.imageInput = try c.decode(Bool.self, forKey: .imageInput)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(self.name, forKey: .name)
        try c.encode(self.efforts, forKey: .efforts)
        try c.encodeNullable(self.defaultEffort, forKey: .defaultEffort)
        try c.encode(self.imageInput, forKey: .imageInput)
    }
}
