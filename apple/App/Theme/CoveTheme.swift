import SwiftUI
import UIKit

/// Cove design tokens for iOS / iPadOS (`design/tokens/tokens.json`, `design/foundations.md`).
///
/// All views outside `Theme/` must reference these semantic roles instead of raw colors,
/// fixed font sizes, or literal spacing/corner-radius numbers (lint H5, H12, H16).
enum CoveTheme {
    enum Colors {
        static let automation = adaptive(dark: 0x6E7178, light: 0x6E7178)
        static let badgeClaude = adaptive(dark: 0xD97757, light: 0xD97757)
        static let badgeCodex = adaptive(dark: 0xFFFFFF, light: 0x2A2A2A)
        static let badgeAgy = adaptive(dark: 0x4F6BED, light: 0x4F6BED)
        static let badgeShell = adaptive(dark: 0x6B6B6B, light: 0x6B6B6B)
        static let badgeInk = adaptive(dark: 0xFFFFFF, light: 0xFFFFFF)
        static let badgeCodexInk = adaptive(dark: 0x000000, light: 0xFFFFFF)
        static let page = adaptive(dark: 0x0B0C0E, light: 0xE4E6E9)
        static let win = adaptive(dark: 0x18191C, light: 0xFFFFFF)
        static let side = adaptive(dark: 0x111214, light: 0xF2F3F6)
        static let surface = adaptive(dark: 0x26272B, light: 0xFFFFFF)

        static let fill = adaptiveAlpha(dark: 0xFFFFFF, darkAlpha: 0.045, light: 0x0C1018, lightAlpha: 0.035)
        static let fill2 = adaptiveAlpha(dark: 0xFFFFFF, darkAlpha: 0.08, light: 0x0C1018, lightAlpha: 0.07)
        static let sel = adaptiveAlpha(dark: 0xFFFFFF, darkAlpha: 0.10, light: 0x0C1018, lightAlpha: 0.08)
        /// What is being tapped, on iPhone and iPad.
        static let press = adaptiveAlpha(dark: 0xFFFFFF, darkAlpha: 0.16, light: 0x0C1018, lightAlpha: 0.12)
        static let hair = adaptiveAlpha(dark: 0xFFFFFF, darkAlpha: 0.10, light: 0x0C1018, lightAlpha: 0.10)
        static let hair2 = adaptiveAlpha(dark: 0xFFFFFF, darkAlpha: 0.05, light: 0x0C1018, lightAlpha: 0.05)
        static let lineStrong = adaptiveAlpha(dark: 0xFFFFFF, darkAlpha: 0.30, light: 0x0C1018, lightAlpha: 0.30)
        static let ring = adaptiveAlpha(dark: 0xFFFFFF, darkAlpha: 0.32, light: 0x0C1018, lightAlpha: 0.30)

        static let text = adaptive(dark: 0xE6E8EB, light: 0x0D0E11)
        static let prose = adaptive(dark: 0xD1D3D6, light: 0x24262A)
        static let text2 = adaptive(dark: 0xA2A6AE, light: 0x474B53)
        static let text3 = adaptive(dark: 0x898E97, light: 0x6A6F78)

        static let accent = adaptive(dark: 0xE6E8EB, light: 0x0D0E11)
        static let onAccent = adaptive(dark: 0x0D0E11, light: 0xFFFFFF)
        static let accentFill = adaptiveAlpha(dark: 0xFFFFFF, darkAlpha: 0.10, light: 0x0C1018, lightAlpha: 0.06)

        static let run = adaptive(dark: 0xE6E8EB, light: 0x0D0E11)
        static let wait = adaptive(dark: 0xF0A93B, light: 0xC47406)
        static let err = adaptive(dark: 0xF2685A, light: 0xD0392B)
        static let markFg = adaptive(dark: 0xC9CCD2, light: 0x4A4E56)

        /// `raised`'s shadow (foundations §Materials and elevation: radius 2, down 1, 4%).
        static let shadow = adaptiveAlpha(dark: 0x000000, darkAlpha: 0.20, light: 0x0C1018, lightAlpha: 0.04)
        /// `pop`'s outer shadow (tokens `shadow.pop`: 0 12px 32px, 40% dark / 14% light).
        static let popShadow = adaptiveAlpha(dark: 0x000000, darkAlpha: 0.40, light: 0x0C1018, lightAlpha: 0.14)
        static let scrim = adaptiveAlpha(dark: 0x000000, darkAlpha: 0.48, light: 0x0C1018, lightAlpha: 0.18)
        static let glass = adaptiveAlpha(dark: 0x242529, darkAlpha: 0.72, light: 0xFAFAFB, lightAlpha: 0.72)
        static let glassEdge = adaptiveAlpha(dark: 0xFFFFFF, darkAlpha: 0.08, light: 0x0C1018, lightAlpha: 0.08)
        static let menuGlass = adaptiveAlpha(dark: 0x28292E, darkAlpha: 0.80, light: 0xFFFFFF, lightAlpha: 0.80)

        static let errBg = adaptiveAlpha(dark: 0xF2685A, darkAlpha: 0.12, light: 0xD0392B, lightAlpha: 0.08)
        static let ok = adaptive(dark: 0x5BC88A, light: 0x1F8A4C)
        static let gitAdd = adaptive(dark: 0x5BC88A, light: 0x1B7A44)
        static let gitMod = adaptive(dark: 0x6AA7F8, light: 0x2864C9)
        static let link = adaptive(dark: 0x86AEF5, light: 0x2160C4)
        static let diffAdd = adaptive(dark: 0x5BC88A, light: 0x1F8A4C)
        static let diffAddBg = adaptiveAlpha(dark: 0x5BC88A, darkAlpha: 0.12, light: 0x1F8A4C, lightAlpha: 0.10)
        static let diffDel = adaptive(dark: 0xF2685A, light: 0xD0392B)
        static let diffDelBg = adaptiveAlpha(dark: 0xF2685A, darkAlpha: 0.12, light: 0xD0392B, lightAlpha: 0.08)

        static let synKeyword = adaptive(dark: 0xC59CF0, light: 0x8A3FB8)
        static let synString = adaptive(dark: 0x8CC08A, light: 0x2C7A3E)
        static let synConstant = adaptive(dark: 0xE3AE6F, light: 0x9A5B00)
        static let synComment = adaptive(dark: 0x898E97, light: 0x6A6F78)
        static let synFunction = adaptive(dark: 0x7AA2F7, light: 0x2F5FC4)

        static let term = adaptive(dark: 0x0B0C0E, light: 0xF7F7F8)

        fileprivate static func adaptive(dark: UInt32, light: UInt32) -> Color {
            Color(
                uiColor: UIColor { traits in
                    uiColor(hex: traits.userInterfaceStyle == .dark ? dark : light, alpha: 1)
                }
            )
        }

        private static func adaptiveAlpha(dark: UInt32, darkAlpha: CGFloat, light: UInt32, lightAlpha: CGFloat) -> Color
        {
            Color(
                uiColor: UIColor { traits in
                    if traits.userInterfaceStyle == .dark {
                        return uiColor(hex: dark, alpha: darkAlpha)
                    }
                    return uiColor(hex: light, alpha: lightAlpha)
                }
            )
        }

        private static func uiColor(hex: UInt32, alpha: CGFloat) -> UIColor {
            let r = CGFloat((hex >> 16) & 0xFF) / 255
            let g = CGFloat((hex >> 8) & 0xFF) / 255
            let b = CGFloat(hex & 0xFF) / 255
            return UIColor(red: r, green: g, blue: b, alpha: alpha)
        }
    }

    /// The soft ground and the character on it of a domain without a logo (tokens `domain-1`…`domain-6`), in the
    /// order of `DomainName.tint`.
    struct DomainTint {
        let ground, ink: Color

        static let all = [
            DomainTint(
                ground: Colors.adaptive(dark: 0x5B4633, light: 0xEEDDCE),
                ink: Colors.adaptive(dark: 0xEED7C4, light: 0x6E421C)),
            DomainTint(
                ground: Colors.adaptive(dark: 0x33465B, light: 0xCEDDEE),
                ink: Colors.adaptive(dark: 0xC4D7EE, light: 0x1C426E)),
            DomainTint(
                ground: Colors.adaptive(dark: 0x5B334F, light: 0xEECEE4),
                ink: Colors.adaptive(dark: 0xEEC4E1, light: 0x6E1C55)),
            DomainTint(
                ground: Colors.adaptive(dark: 0x3D335B, light: 0xD5CEEE),
                ink: Colors.adaptive(dark: 0xCEC4EE, light: 0x2F1C6E)),
            DomainTint(
                ground: Colors.adaptive(dark: 0x5B333A, light: 0xEECED3),
                ink: Colors.adaptive(dark: 0xEEC4CB, light: 0x6E1C29)),
            DomainTint(
                ground: Colors.adaptive(dark: 0x33525B, light: 0xCEE6EE),
                ink: Colors.adaptive(dark: 0xC4E4EE, light: 0x1C5B6E)),
        ]
    }

    enum Typography {
        static let largeTitle = Font.largeTitle.weight(.bold)
        static let title2 = Font.title2.weight(.medium)
        static let headline = Font.headline.weight(.semibold)
        static let body = Font.body
        static let bodyMedium = Font.body.weight(.medium)
        static let subheadline = Font.subheadline
        static let subheadlineMedium = Font.subheadline.weight(.medium)
        static let subheadlineSemibold = Font.subheadline.weight(.semibold)
        static let footnote = Font.footnote
        static let footnoteMedium = Font.footnote.weight(.medium)
        static let code = Font.footnote.monospaced()
        static let codeBold = Font.footnote.monospaced().weight(.semibold)
        /// The conversation's own tier (`chat` 17/25): replies, bubbles, letters, error cards.
        static let chat = Font.body
    }

    /// The conversation's Markdown tier (foundations §Type “Conversation body”, tokens `type.scale.touch`): sizes the
    /// Markdown theme scales with Dynamic Type, relative to the body style.
    enum Chat {
        static let size: CGFloat = 17
        static let lineHeight: CGFloat = 25
        /// 25pt lines on 17pt text (in ems over the font's own line height).
        static let lineSpacing: CGFloat = 0.28
        /// Opened thinking: `subheadline` 15/20.
        static let thinking: CGFloat = 15
        static let thinkingLineSpacing: CGFloat = 0.14
        static let h1: CGFloat = 21
        static let h2: CGFloat = 19
        static let h3: CGFloat = 17
        /// Headings run at about 1.3 (21/27, 19/25, 17/22).
        static let headingLineSpacing: CGFloat = 0.1
        /// 20pt lines on 13pt monospaced code.
        static let codeLineSpacing: CGFloat = 4
        static let cellY: CGFloat = 6
        static let blockGap: CGFloat = 10
        static let headingTop: CGFloat = 16
        static let headingBottom: CGFloat = 6
        static let listGap: CGFloat = 6
        static let ruleGap: CGFloat = 20
        static let quoteBar: CGFloat = 2
    }

    enum Space {
        static let tight: CGFloat = 4
        static let s1: CGFloat = 8
        static let s1Half: CGFloat = 12
        static let s2: CGFloat = 16
        static let s3: CGFloat = 24
        static let s4: CGFloat = 32
        static let cardTop: CGFloat = 14
        static let cardBottom: CGFloat = 10
        static let codeX: CGFloat = 12
        static let buttonGap: CGFloat = 8
        static let spine: CGFloat = 24
    }

    enum Size {
        static let pluginInline: CGFloat = 16
        static let pluginCard: CGFloat = 40
        static let pluginHero: CGFloat = 64
        static let pluginRow: CGFloat = 36
        static let replyGap: CGFloat = 20
        static let turnGap: CGFloat = 40
        static let row: CGFloat = 44
        static let branch: CGFloat = 44
        static let group: CGFloat = 40
        /// A device's slot in the session list, the row at its bottom (`device`).
        static let device: CGFloat = 52
        static let mark: CGFloat = 20
        /// The least a topic's tree takes where it comes down over a wide window (`topic-tree`).
        static let topicTree: CGFloat = 360
        /// The domain filter's logo, the square several share, and the one before a name in its menu (`domain`,
        /// `domain-group`, `domain-item`).
        static let domain: CGFloat = 44
        static let domainGroup: CGFloat = 44
        static let domainItem: CGFloat = 26
        static let markLarge: CGFloat = 24
        /// The current agent's mark in the middle of the new-session page (`mark-hero`).
        static let markHero: CGFloat = 44
        /// The device pills of the Choose Environment sheet (`chip`).
        static let chip: CGFloat = 36
        static let dot: CGFloat = 8
        static let dotSmall: CGFloat = 6
        static let dotRing: CGFloat = 2
        /// The running spinner at a row's end (`spin`): a three-quarter arc `dotRing` thick.
        static let spin: CGFloat = 13
        static let icon: CGFloat = 18
        static let iconSm: CGFloat = 16
        static let hit: CGFloat = 44
        /// components §1: the share of its row a pinned repository's name keeps at most (desktop `max-w-3/5`).
        static let pinnedNameShare: CGFloat = 0.6
        static let nav: CGFloat = 44
        static let toolbar: CGFloat = 48
        static let tag: CGFloat = 22
        static let send: CGFloat = 32
        static let composer: CGFloat = 96
        static let option: CGFloat = 52
        static let button: CGFloat = 44
        static let askRow: CGFloat = 44
        static let index: CGFloat = 22
        static let field: CGFloat = 44
        static let hero: CGFloat = 72
        static let qr: CGFloat = 200
        static let thumb: CGFloat = 56
        static let file: CGFloat = 220
        /// About 12 rows of a setup's output (`design/modules.md` §4).
        static let setupOutput: CGFloat = 220
        static let hairline: CGFloat = 0.5
        static let stroke: CGFloat = 1
        static let selectedStroke: CGFloat = 1.5
        static let iconStroke: CGFloat = 1.75
        static let gitMark: CGFloat = 3
        static let diffGutter: CGFloat = 34
        static let readerMaxWidth: CGFloat = 720
        static let terminalKeyHeight: CGFloat = 34
        static let terminalKeyMinWidth: CGFloat = 38
        static let meterHeight: CGFloat = 6
        static let meterBarWidth: CGFloat = 44
        static let cpuBarWidth: CGFloat = 3
        static let cpuBarHeight: CGFloat = 14
        static let cpuBarDetailHeight: CGFloat = 24
        static let runBar: CGFloat = 4
        static let runBarHeight: CGFloat = 16
        static let connectorHeight: CGFloat = 20
        static let jump: CGFloat = 36
        static let fade: CGFloat = 24
        static let composerLine: CGFloat = 52
        /// components §7: a card stops at this share of the screen height and scrolls inside.
        static let cardScreenShare: CGFloat = 0.55
        static let codeHead: CGFloat = 44
        static let markdownColumn: CGFloat = 220
        static let thinkingRule: CGFloat = 2
        static let raisedShadow: CGFloat = 2
        static let popShadow: CGFloat = 16
        static let popShadowY: CGFloat = 6
    }

    enum Radius {
        static let item: CGFloat = 6
        static let row: CGFloat = 8
        static let field: CGFloat = 8
        static let tag: CGFloat = 6
        static let menu: CGFloat = 12
        static let dialog: CGFloat = 14
        static let card: CGFloat = 12
        static let ask: CGFloat = 16
        static let index: CGFloat = 4
        static let menuTouch: CGFloat = 20
        static let pill: CGFloat = 9999
        static let composer: CGFloat = 24
        static let bubble: CGFloat = 16
    }

    enum Opacity {
        static let idle: Double = 0.45
        static let dimmed: Double = 0.35
        static let disabled: Double = 0.45
        static let subtle: Double = 0.72
        static let unsent: Double = 0.6
    }

    /// Durations in seconds (tokens `duration`, `design/motion.md`).
    enum Motion {
        static let quick: Double = 0.10
        static let fast: Double = 0.15
        static let base: Double = 0.20
        static let shimmer: Double = 2.0
        /// One turn of a spinner (`spin`): the running mark and the reconnecting spinner.
        static let spin: Double = 0.9
        /// How far a card rises as it appears, and sinks as it goes.
        static let cardRise: CGFloat = 8
        static let cardSink: CGFloat = 4
    }

    /// Delays in seconds (tokens `delay`, `design/states.md`).
    enum Delay {
        static let load: Double = 0.3
        static let copied: Double = 1.5
        /// Successful device badges after a round (`delay.update`, design/modules.md §4).
        static let update: TimeInterval = 2.5
        /// How long a finger rests on a session-list row before it lifts to be reordered (`delay.lift`).
        static let lift: Double = 0.5
    }
}

/// Syntax colors mirror the five syn-* roles in tokens.json. HighlightSwift imports CSS as attributed text.
extension CoveTheme {
    static func syntaxCSS(dark: Bool) -> String {
        let traits = UITraitCollection(userInterfaceStyle: dark ? .dark : .light)
        func hex(_ color: Color) -> String {
            let resolved = UIColor(color).resolvedColor(with: traits)
            var red: CGFloat = 0
            var green: CGFloat = 0
            var blue: CGFloat = 0
            resolved.getRed(&red, green: &green, blue: &blue, alpha: nil)
            let channels = [red, green, blue].map { String(format: "%02X", Int(($0 * 255).rounded())) }
            return "#" + channels.joined()
        }
        return """
            .hljs { color: \(hex(Colors.text)); }
            .hljs-keyword, .hljs-selector-tag, .hljs-type, .hljs-meta { color: \(hex(Colors.synKeyword)); }
            .hljs-string, .hljs-regexp, .hljs-addition { color: \(hex(Colors.synString)); }
            .hljs-number, .hljs-literal, .hljs-variable, .hljs-symbol { color: \(hex(Colors.synConstant)); }
            .hljs-comment, .hljs-quote { color: \(hex(Colors.synComment)); }
            .hljs-title, .hljs-built_in, .hljs-attr, .hljs-name { color: \(hex(Colors.synFunction)); }
            """
    }
}
