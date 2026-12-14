import Foundation

/// Semantic ANSI foreground color extracted from SGR escape sequences (`design/fixtures/ansi.js`).
public enum ANSIColor: Hashable, Sendable {
    case ansiBlack
    case ansiRed
    case ansiGreen
    case ansiYellow
    case ansiBlue
    case ansiMagenta
    case ansiCyan
    case ansiWhite
    case ansiBrightBlack
    case ansiBrightRed
    case ansiBrightGreen
    case ansiBrightYellow
    case ansiBrightBlue
    case ansiBrightMagenta
    case ansiBrightCyan
    case ansiBrightWhite
    case rgb(red: UInt8, green: UInt8, blue: UInt8)
}

/// One styled text run emitted by ``ANSIParser``.
public struct ANSIRun: Hashable, Sendable {
    public let text: String
    public let color: ANSIColor?
    public let bold: Bool
    public let dim: Bool

    public init(text: String, color: ANSIColor? = nil, bold: Bool = false, dim: Bool = false) {
        self.text = text
        self.color = color
        self.bold = bold
        self.dim = dim
    }
}

/// Pure ANSI SGR escape-code parser for command tool outputs (`design/fixtures/ansi.js`).
public enum ANSIParser {
    private static let basicColors: [ANSIColor] = [
        .ansiBlack, .ansiRed, .ansiGreen, .ansiYellow, .ansiBlue, .ansiMagenta, .ansiCyan, .ansiWhite,
    ]
    private static let brightColors: [ANSIColor] = [
        .ansiBrightBlack, .ansiBrightRed, .ansiBrightGreen, .ansiBrightYellow,
        .ansiBrightBlue, .ansiBrightMagenta, .ansiBrightCyan, .ansiBrightWhite,
    ]

    /// Splits a line with ANSI SGR sequences into styled runs without escape characters.
    public static func parse(_ line: String) -> [ANSIRun] {
        var runs: [ANSIRun] = []
        var color: ANSIColor?
        var bold = false
        var dim = false

        var cursor = line.startIndex
        let end = line.endIndex

        while cursor < end {
            guard let esc = line[cursor...].firstIndex(of: "\u{1B}") else {
                appendRun(String(line[cursor..<end]), color: color, bold: bold, dim: dim, to: &runs)
                break
            }

            if esc > cursor {
                appendRun(String(line[cursor..<esc]), color: color, bold: bold, dim: dim, to: &runs)
            }

            let next = line.index(after: esc)
            guard next < end, line[next] == "[" else {
                appendRun("\u{1B}", color: color, bold: bold, dim: dim, to: &runs)
                cursor = next
                continue
            }

            var scan = line.index(after: next)
            while scan < end, line[scan].isASCII, line[scan].isNumber || line[scan] == ";" {
                scan = line.index(after: scan)
            }

            guard scan < end, line[scan] == "m" else {
                cursor = next
                continue
            }

            let paramSlice = line[line.index(after: next)..<scan]
            applySGR(paramSlice, color: &color, bold: &bold, dim: &dim)
            cursor = line.index(after: scan)
        }

        return runs
    }

    /// Returns `line` with all ANSI SGR escape sequences removed.
    public static func strip(_ line: String) -> String {
        parse(line).map(\.text).joined()
    }

    private static func appendRun(
        _ text: String,
        color: ANSIColor?,
        bold: Bool,
        dim: Bool,
        to runs: inout [ANSIRun]
    ) {
        guard !text.isEmpty else { return }
        runs.append(ANSIRun(text: text, color: color, bold: bold, dim: dim))
    }

    private static func applySGR(
        _ params: Substring,
        color: inout ANSIColor?,
        bold: inout Bool,
        dim: inout Bool
    ) {
        let codes: [Int] =
            params.isEmpty
            ? [0]
            : params.split(separator: ";", omittingEmptySubsequences: false).map { Int($0) ?? 0 }

        var index = 0
        while index < codes.count {
            let code = codes[index]
            switch code {
            case 0:
                color = nil
                bold = false
                dim = false
            case 1:
                bold = true
            case 2:
                dim = true
            case 22:
                bold = false
                dim = false
            case 39:
                color = nil
            case 30...37:
                color = basicColors[code - 30]
            case 90...97:
                color = brightColors[code - 90]
            case 38:
                if index + 2 < codes.count, codes[index + 1] == 5 {
                    color = color256(codes[index + 2])
                    index += 2
                }
            default:
                break
            }
            index += 1
        }
    }

    private static func color256(_ n: Int) -> ANSIColor {
        if n >= 0 && n < 8 {
            return basicColors[n]
        }
        if n >= 8 && n < 16 {
            return brightColors[n - 8]
        }
        if n >= 232 && n <= 255 {
            let gray = UInt8(clamping: 8 + (n - 232) * 10)
            return .rgb(red: gray, green: gray, blue: gray)
        }
        if n >= 16 && n <= 231 {
            let cube = n - 16
            let r = cube / 36
            let g = (cube / 6) % 6
            let b = cube % 6
            func channel(_ c: Int) -> UInt8 { c == 0 ? 0 : UInt8(55 + c * 40) }
            return .rgb(red: channel(r), green: channel(g), blue: channel(b))
        }
        return .ansiWhite
    }
}
