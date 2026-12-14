import CoveKit
import Testing

@Suite("Avatar rules")
struct ProfileRulesTests {
    @Test func initialSkipsPunctuationAndUppercases() {
        #expect(ProfileRules.initialOf("  tara") == "T")
        #expect(ProfileRules.initialOf("  \u{1F3E0} lab") == "L")
        #expect(ProfileRules.initialOf("") == "?")
        #expect(ProfileRules.initialOf("\u{00B7}\u{5C0F}\u{6797}") == "\u{5C0F}")
        #expect(ProfileRules.initialOf("42 club") == "4")
        #expect(ProfileRules.initialOf("  …  ") == "?")
    }

    @Test func colorIsTheCodePointSumModuloEightLikeThePrototype() {
        // "tara": 116 + 97 + 114 + 97 = 424, 424 % 8 = 0 → avatar1.
        #expect(ProfileRules.avatarColor("tara") == 1)
        // "Ann": 65 + 110 + 110 = 285, 285 % 8 = 5 → avatar6.
        #expect(ProfileRules.avatarColor(" Ann ") == 6)
        #expect((1...8).contains(ProfileRules.avatarColor("\u{5C0F}\u{6797}")))
    }
}
