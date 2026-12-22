import Foundation

/// What a terminal shows, as the text of the picture its node draws for every attach (ABP terminal.md, "The picture on
/// attach"): a full reset, then the rows from top to bottom with their colors, a row that wrapped joined to the next.
/// Moves appear only over blank cells and after the last row, so reading the rows takes no emulator.
enum TerminalPicture {
    static func opens(_ frame: Data) -> Bool {
        frame.starts(with: [0x1B, 0x63])
    }

    static func text(_ picture: Data) -> String {
        var rows = [""]
        // A wrap with other colors after it is drawn by writing one cell over the edge and erasing it.
        let drawn = String(decoding: picture, as: UTF8.self).replacing("-\u{1B}[1D\u{1B}[1X", with: "")
        var rest = drawn.unicodeScalars[...]
        while let scalar = rest.popFirst() {
            switch scalar {
            case "\u{1B}": rows[rows.count - 1] += sequence(&rest)
            case "\n": rows.append("")
            case "\u{0}"..<" ", "\u{7F}": break
            default: rows[rows.count - 1].unicodeScalars.append(scalar)
            }
        }
        let trimmed = rows.map { row in String(row.reversed().drop { $0 == " " }.reversed()) }
        let last = trimmed.lastIndex { !$0.isEmpty } ?? -1
        return trimmed[...last].drop { $0.isEmpty }.joined(separator: "\n")
    }

    /// Reads past one escape sequence; what it stands for in text: the blank cells it moves over, or nothing.
    private static func sequence(_ rest: inout Substring.UnicodeScalarView) -> String {
        guard let kind = rest.popFirst() else { return "" }
        switch kind {
        case "[":
            var parameters = ""
            while let scalar = rest.popFirst() {
                guard ("@"..."~").contains(scalar) else {
                    parameters.unicodeScalars.append(scalar)
                    continue
                }
                return scalar == "C" ? String(repeating: " ", count: min(Int(parameters) ?? 1, 1000)) : ""
            }
        case "]", "P", "^", "_":
            // A string, such as the title, up to BEL or ESC \.
            while let scalar = rest.popFirst(), scalar != "\u{7}" {
                guard scalar == "\u{1B}" else { continue }
                rest = rest.dropFirst()
                break
            }
        case " "..."/": rest = rest.dropFirst()
        default: break
        }
        return ""
    }
}
