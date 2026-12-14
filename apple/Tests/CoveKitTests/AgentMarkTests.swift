import CoveKit
import Testing

@Suite struct AgentMarkTests {
    @Test func builtInAgentsUseTheSharedAssetKeys() {
        let expected = ["claude-code": "claude", "codex": "codex", "agy": "agy", "shell": "shell"]
        #expect(Set(AgentCatalog.pickerOrder) == Set(expected.keys))
        for (id, key) in expected {
            #expect(AgentMark.key(for: id) == key)
        }
    }

    @Test func aliasesIgnoreCaseAndUnknownAgentsHaveNoMark() {
        #expect(AgentMark.key(for: "Claude") == "claude")
        #expect(AgentMark.key(for: "Antigravity") == "agy")
        #expect(AgentMark.key(for: "CODEX") == "codex")
        #expect(AgentMark.key(for: "other") == nil)
        #expect(AgentMark.key(for: "") == nil)
    }
}
