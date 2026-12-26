import Foundation

/// What a domain's name may be, and the character and tint that stand for a domain without a logo. The same rules as
/// `backend/src/ops/domain-name.ts`, held together by `design/usecases/domain-name.json`.
public enum DomainName {
    /// 8 Chinese characters or 16 letters: a wide character counts as two.
    static let maxWidth = 16

    /// Hangul, kana, Han and full-width forms, and emoji.
    private static let wide: [ClosedRange<UInt32>] = [
        0x1100...0x115F, 0x2E80...0xA4CF, 0xA960...0xA97F, 0xAC00...0xD7A3, 0xF900...0xFAFF, 0xFE30...0xFE6F,
        0xFF00...0xFF60, 0xFFE0...0xFFE6, 0x1F000...0x1FAFF, 0x20000...0x3FFFD,
    ]

    public static func fits(_ name: String) -> Bool {
        let width = name.trimmingCharacters(in: .whitespacesAndNewlines).reduce(0) { width, character in
            let first = character.unicodeScalars.first?.value ?? 0
            return width + (wide.contains { $0.contains(first) } ? 2 : 1)
        }
        return width <= maxWidth
    }

    /// The first character of the name.
    public static func label(_ name: String) -> String {
        String(name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(1))
    }

    /// How many tints there are for domains without a logo (`domain-1` and up in `design/tokens/tokens.json`).
    static let tints = 6

    /// Which tint, from 0, a domain has among those joined: its own by id, or the next free one in the order of the ids.
    public static func tint(_ id: String, joined: [String]) -> Int {
        let own = { (id: String) in id.utf8.reduce(0) { $0 + Int($1) } % tints }
        var taken: Set<Int> = []
        for each in joined.sorted() {
            if taken.count == tints { taken.removeAll() }
            var tint = own(each)
            while taken.contains(tint) { tint = (tint + 1) % tints }
            if each == id { return tint }
            taken.insert(tint)
        }
        return own(id)
    }
}
