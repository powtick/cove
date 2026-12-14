import CoveKit
import SwiftUI

/// Dark and light 16-color terminal palettes (`design/tokens/tokens.json` §terminal).
///
/// Exempt from the no-green UI rule (H12) because command output carries ANSI semantics.
enum TerminalPalette {
    struct Palette {
        let ansi: [UInt32]
    }

    static let dark = Palette(
        ansi: [
            0x1B1C20, 0xF2685A, 0x8CC08A, 0xF0A93B,
            0x7AA2F7, 0xC59CF0, 0x7CC4D8, 0xD7DAE0,
            0x6B7079, 0xFF8A7D, 0xA6D4A3, 0xFFC56B,
            0x9BB8FF, 0xD8B6FF, 0x9AD8E8, 0xFFFFFF,
        ]
    )

    static let light = Palette(
        ansi: [
            0x1E2024, 0xC8372A, 0x3C7A3A, 0xB07000,
            0x2F5BD3, 0x8A4FC7, 0x21788C, 0x8A8F98,
            0x6B7079, 0xD9483A, 0x4C8C4A, 0xC78600,
            0x3F6BE3, 0x9A5FD7, 0x2F889C, 0x1E2024,
        ]
    )

    static func palette(for scheme: ColorScheme) -> Palette {
        scheme == .dark ? dark : light
    }

    /// Maps an `ANSIColor` parsed by `CoveKit.ANSIParser` to a SwiftUI `Color` for command output blocks.
    static func color(for ansi: ANSIColor, scheme: ColorScheme) -> SwiftUI.Color {
        let p = palette(for: scheme)
        switch ansi {
        case .ansiBlack: return swiftUIColor(hex: p.ansi[0])
        case .ansiRed: return swiftUIColor(hex: p.ansi[1])
        case .ansiGreen: return swiftUIColor(hex: p.ansi[2])
        case .ansiYellow: return swiftUIColor(hex: p.ansi[3])
        case .ansiBlue: return swiftUIColor(hex: p.ansi[4])
        case .ansiMagenta: return swiftUIColor(hex: p.ansi[5])
        case .ansiCyan: return swiftUIColor(hex: p.ansi[6])
        case .ansiWhite: return swiftUIColor(hex: p.ansi[7])
        case .ansiBrightBlack: return swiftUIColor(hex: p.ansi[8])
        case .ansiBrightRed: return swiftUIColor(hex: p.ansi[9])
        case .ansiBrightGreen: return swiftUIColor(hex: p.ansi[10])
        case .ansiBrightYellow: return swiftUIColor(hex: p.ansi[11])
        case .ansiBrightBlue: return swiftUIColor(hex: p.ansi[12])
        case .ansiBrightMagenta: return swiftUIColor(hex: p.ansi[13])
        case .ansiBrightCyan: return swiftUIColor(hex: p.ansi[14])
        case .ansiBrightWhite: return swiftUIColor(hex: p.ansi[15])
        case .rgb(let r, let g, let b):
            return SwiftUI.Color(red: Double(r) / 255, green: Double(g) / 255, blue: Double(b) / 255)
        }
    }

    static func line(_ raw: String, scheme: ColorScheme) -> Text {
        let runs = ANSIParser.parse(raw)
        if runs.isEmpty {
            return Text(" ").font(CoveTheme.Typography.code)
        }
        var attributed = AttributedString()
        for run in runs {
            var segment = AttributedString(run.text)
            segment.font = run.bold ? CoveTheme.Typography.codeBold : CoveTheme.Typography.code
            if let ansiColor = run.color {
                segment.foregroundColor = TerminalPalette.color(for: ansiColor, scheme: scheme)
            } else {
                segment.foregroundColor = run.dim ? CoveTheme.Colors.text3 : CoveTheme.Colors.text
            }
            attributed.append(segment)
        }
        return Text(attributed)
    }

    private static func swiftUIColor(hex: UInt32) -> SwiftUI.Color {
        let r = Double((hex >> 16) & 0xFF) / 255
        let g = Double((hex >> 8) & 0xFF) / 255
        let b = Double(hex & 0xFF) / 255
        return SwiftUI.Color(red: r, green: g, blue: b)
    }
}
