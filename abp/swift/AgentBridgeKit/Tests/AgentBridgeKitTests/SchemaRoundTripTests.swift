import AgentBridgeKit
import Foundation
import Testing

/// Every schema in `schema/` decodes its samples and encodes them back to what zod gives for them
/// (`Tests/Samples/schema-samples.json`, written and checked against zod by `bun run codegen`):
/// defaults filled in, unknown members dropped, unknown variants and values kept.
@Suite struct SchemaRoundTripTests {
    static let samples: JSONObject = (try? Repository.json("swift/AgentBridgeKit/Tests/Samples/schema-samples.json").objectValue) ?? [:]
    static let names = samples.keys.sorted()

    @Test func everySchemaHasATypeAndSamples() {
        let files = Repository.files(in: "schema", withExtension: "json").filter { $0 != "method-categories.json" }
        let schemas = Set(files.map { String($0.dropLast(".json".count)) })
        #expect(!schemas.isEmpty)
        #expect(Set(SchemaRoundTripTests.names) == schemas)
        #expect(Set(schemaTypes.keys) == schemas)
        for name in SchemaRoundTripTests.names {
            #expect((SchemaRoundTripTests.samples[name]?.arrayValue ?? []).count >= 1, "\(name) has no samples")
        }
    }

    @Test(arguments: names) func roundTrip(_ name: String) throws {
        let decode = try #require(schemaTypes[name], "no Swift type for \(name)")
        for sample in SchemaRoundTripTests.samples[name]?.arrayValue ?? [] {
            let what = sample["what"]?.stringValue ?? ""
            let input = try #require(sample["input"])
            let expected = sample["output"] ?? input
            let actual = try decode(input.serialized())
            #expect(jsonEqual(actual, expected), "\(name), \(what): \(actual) != \(expected)")
            // Writing what was written gives the same again.
            #expect(try decode(actual.serialized()) == actual, "\(name), \(what): not stable")
        }
    }
}
