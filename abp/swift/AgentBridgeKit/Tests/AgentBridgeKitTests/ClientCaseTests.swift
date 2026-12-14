import AgentBridgeKit
import Foundation
import Testing

/// Every case in `spec/client-cases/`, the same cases the TypeScript engine passes.
@Suite struct ClientCaseTests {
    static let cases = Repository.files(in: "spec/client-cases", withExtension: "json")

    @Test func casesAreThere() {
        #expect(ClientCaseTests.cases.count >= 20)
    }

    @Test(arguments: cases) func clientCase(_ name: String) throws {
        let testCase = try Repository.json("spec/client-cases/\(name)")
        let mismatches = try ClientCaseRunner.run(testCase)
        #expect(mismatches.isEmpty, "\(mismatches.map(\.description).joined(separator: "\n"))")
    }

    @Test func aMismatchIsReported() throws {
        // The runner itself: a wrong expectation fails.
        let testCase = try json(
            """
            {"description": "x", "steps": [
              {"do": "command", "command": {"method": "ping", "params": {}}, "expect": [{"type": "synced", "session": "s1"}]}
            ]}
            """
        )
        #expect(try ClientCaseRunner.run(testCase).count == 1)
    }
}
