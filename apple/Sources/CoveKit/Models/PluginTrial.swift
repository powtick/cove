import AgentBridgeKit
import Foundation

/// Desktop and phone both start with a JSON object of required arguments. Only
/// callers with a local upload can supply a declared file field.
public struct PluginTrialForm: Sendable {
    public var arguments: String
    public let fields: [Field]
    public let canTry: Bool
    public struct Field: Sendable {
        public let name: String
        public let detail: String
    }
    public init(tool: PluginTool) {
        let schema = tool.inputSchema
        let properties: JSONObject
        if case .object(let p) = schema["properties"] { properties = p } else { properties = [:] }
        let required: [String]
        if case .array(let keys) = schema["required"] {
            required = keys.compactMap(\.stringValue)
        } else {
            required = []
        }
        let files = Set(
            properties.compactMap { name, property -> String? in
                let type = property["type"]?.stringValue
                let item = type == "array" ? property["items"] : property
                return item?["type"]?.stringValue == "string" && item?["format"]?.stringValue == "file" ? name : nil
            })
        fields = properties.keys.sorted().filter { !files.contains($0) }.map {
            Field(name: $0, detail: properties[$0]?["description"]?.stringValue ?? "")
        }
        canTry = files.isDisjoint(with: required)
        let blank = Dictionary(uniqueKeysWithValues: Set(required).subtracting(files).map { ($0, "") })
        let data = try? JSONSerialization.data(withJSONObject: blank, options: [.prettyPrinted, .sortedKeys])
        arguments = blank.isEmpty ? "{}" : data.flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
    }
    public var parsed: JSONObject? { try? JSONDecoder().decode(JSONObject.self, from: Data(arguments.utf8)) }
}
