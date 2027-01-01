import CoveKit
import SwiftUI

/// Cove brand logo (option D "narrow-mouthed cove", `design/tokens/marks.js`).
struct CoveLogoView: View {
    let size: CGFloat

    init(size: CGFloat = CoveTheme.Size.hero) {
        self.size = size
    }

    var body: some View {
        Canvas { context, canvasSize in
            let scale = min(canvasSize.width, canvasSize.height) / 24
            let center = CGPoint(x: canvasSize.width / 2, y: canvasSize.height / 2)
            let radius = 8 * scale
            var ring = Path()
            ring.addArc(
                center: center,
                radius: radius,
                startAngle: .degrees(-27),
                endAngle: .degrees(-63),
                clockwise: false
            )
            context.stroke(
                ring,
                with: .foreground,
                style: StrokeStyle(lineWidth: 2.4 * scale, lineCap: .round)
            )
            let dotRadius = 2.6 * scale
            let dotRect = CGRect(
                x: center.x - dotRadius,
                y: center.y - dotRadius,
                width: dotRadius * 2,
                height: dotRadius * 2
            )
            context.fill(Path(ellipseIn: dotRect), with: .foreground)
        }
        .foregroundStyle(CoveTheme.Colors.text)
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

/// Agent trademark mark rendered from `design/tokens/marks.js` using a table lookup (code rule C3).
///
/// It never carries state (that sits at the row's end, `StatusDotView`): given a session's state, a seen session's
/// mark and one whose device is out of reach fade to `opacity.idle` in their own colors (foundations §Icons and marks).
struct AgentMarkView: View {
    let agentID: String
    var state: SessionDotState?
    var size: CGFloat = CoveTheme.Size.mark

    var body: some View {
        AgentGlyph(agentID: agentID, size: size)
            .opacity(state == SessionDotState.none || state == .offline ? CoveTheme.Opacity.idle : 1)
            .frame(width: size, height: size)
            .accessibilityHidden(true)
    }
}

/// The same mark as a picture, which is all a system menu takes.
struct AgentMarkImage: View {
    let agentID: String
    @Environment(\.displayScale) private var scale
    @Environment(\.colorScheme) private var scheme
    @ScaledMetric(relativeTo: .body) private var size = CoveTheme.Size.mark

    var body: some View {
        let renderer = ImageRenderer(
            content: AgentMarkView(agentID: agentID, size: size).environment(\.colorScheme, scheme))
        renderer.scale = scale
        return renderer.uiImage.map { Image(uiImage: $0).renderingMode(.original) }
    }
}

/// The current agent's mark in the middle of the new-session page (components §11): the same glyph enlarged to
/// `mark-hero`, in one colour (`text3`), never the brand's.
struct AgentHeroMark: View {
    let agentID: String

    var body: some View {
        AgentGlyph(agentID: agentID, size: CoveTheme.Size.markHero, tint: CoveTheme.Colors.text3)
            .accessibilityHidden(true)
    }
}

/// Pure vector glyph for an agent identifier via dictionary lookup (never `if`/`switch` on agent names).
struct AgentGlyph: View {
    let agentID: String
    let size: CGFloat
    /// One colour for the whole glyph instead of the brand's.
    var tint: Color?

    var body: some View {
        let descriptor = AgentMarkRegistry.lookup(agentID)
        switch descriptor {
        case .filled(let viewBox, let path, let fill):
            SVGVectorShape(viewBox: viewBox, rawPath: path)
                .fill(tint.map { AnyShapeStyle($0) } ?? fill.shapeStyle)
                .frame(width: size, height: size)
        case .terminalStroke:
            TerminalMarkShape()
                .stroke(
                    tint ?? CoveTheme.Colors.markFg,
                    style: StrokeStyle(
                        lineWidth: max(1.4, size * (2.0 / 24.0)),
                        lineCap: .round,
                        lineJoin: .round
                    )
                )
                .frame(width: size, height: size)
        }
    }
}

/// Vector geometry and brand colors indexed by the shared `design/tokens/marks.js` keys.
private enum AgentMarkRegistry {
    enum FillStyle {
        case solid(Color)
        case currentText
        case agyGradient

        var shapeStyle: AnyShapeStyle {
            switch self {
            case .solid(let color):
                return AnyShapeStyle(color)
            case .currentText:
                return AnyShapeStyle(CoveTheme.Colors.text)
            case .agyGradient:
                return AnyShapeStyle(
                    LinearGradient(
                        stops: [
                            .init(color: Color(red: 0xFC / 255, green: 0x41 / 255, blue: 0x3D / 255), location: 0.0),
                            .init(color: Color(red: 0xFB / 255, green: 0xBC / 255, blue: 0x04 / 255), location: 0.30),
                            .init(color: Color(red: 0x74 / 255, green: 0x9B / 255, blue: 0xFF / 255), location: 0.62),
                            .init(color: Color(red: 0x31 / 255, green: 0x86 / 255, blue: 0xFF / 255), location: 1.0),
                        ],
                        startPoint: UnitPoint(x: 0.82, y: 0.10),
                        endPoint: UnitPoint(x: 0.22, y: 0.92)
                    )
                )
            }
        }
    }

    enum Descriptor {
        case filled(viewBox: CGRect, path: Path, fill: FillStyle)
        case terminalStroke
    }

    private static let claudePath = SVGPathParser.parse(
        "m4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z"
    )
    private static let codexPath = SVGPathParser.parse(
        "M75.91 73.628V62.232c0-.96.36-1.68 1.199-2.16l22.912-13.194c3.119-1.8 6.838-2.639 10.676-2.639 14.394 0 23.511 11.157 23.511 23.032 0 .839 0 1.799-.12 2.758l-23.752-13.914c-1.439-.84-2.879-.84-4.318 0L75.91 73.627Zm53.499 44.383v-27.23c0-1.68-.72-2.88-2.159-3.719L97.142 69.55l9.836-5.638c.839-.48 1.559-.48 2.399 0l22.912 13.195c6.598 3.839 11.035 11.995 11.035 19.912 0 9.116-5.397 17.513-13.915 20.992v.001Zm-60.577-23.99-9.836-5.758c-.84-.48-1.2-1.2-1.2-2.16v-26.39c0-12.834 9.837-22.55 23.152-22.55 5.039 0 9.716 1.679 13.676 4.678L70.993 55.516c-1.44.84-2.16 2.039-2.16 3.719v34.787-.002Zm21.173 12.234L75.91 98.339V81.546l14.095-7.917 14.094 7.917v16.793l-14.094 7.916Zm9.056 36.467c-5.038 0-9.716-1.68-13.675-4.678l23.631-13.676c1.439-.839 2.159-2.038 2.159-3.718V85.863l9.956 5.757c.84.48 1.2 1.2 1.2 2.16v26.389c0 12.835-9.957 22.552-23.27 22.552v.001Zm-28.43-26.75L47.72 102.778c-6.599-3.84-11.036-11.996-11.036-19.913 0-9.236 5.518-17.513 14.034-20.992v27.35c0 1.68.72 2.879 2.16 3.718l29.989 17.393-9.837 5.638c-.84.48-1.56.48-2.399 0Zm-1.318 19.673c-13.555 0-23.512-10.196-23.512-22.792 0-.959.12-1.919.24-2.879l23.63 13.675c1.44.84 2.88.84 4.32 0l30.108-17.392v11.395c0 .96-.361 1.68-1.2 2.16l-22.912 13.194c-3.119 1.8-6.837 2.639-10.675 2.639Zm29.748 14.274c14.515 0 26.63-10.316 29.39-23.991 13.434-3.479 22.071-16.074 22.071-28.91 0-8.396-3.598-16.553-10.076-22.43.6-2.52.96-5.039.96-7.557 0-17.153-13.915-29.99-29.989-29.99-3.239 0-6.358.48-9.477 1.56-5.398-5.278-12.835-8.637-20.992-8.637-14.515 0-26.63 10.316-29.39 23.991-13.434 3.48-22.07 16.074-22.07 28.91 0 8.396 3.598 16.553 10.075 22.431-.6 2.519-.96 5.038-.96 7.556 0 17.154 13.915 29.989 29.99 29.989 3.238 0 6.357-.479 9.476-1.559 5.397 5.278 12.835 8.637 20.992 8.637Z"
    )
    private static let agyPath = SVGPathParser.parse(
        "M89.6992 93.695C94.3659 97.195 101.366 94.8617 94.9492 88.445C75.6992 69.7783 79.7825 18.445 55.8659 18.445C31.9492 18.445 36.0325 69.7783 16.7825 88.445C9.78251 95.445 17.3658 97.195 22.0325 93.695C40.1159 81.445 38.9492 59.8617 55.8659 59.8617C72.7825 59.8617 71.6159 81.445 89.6992 93.695Z"
    )

    private static let table: [String: Descriptor] = [
        "claude": .filled(
            viewBox: CGRect(x: 0, y: 0, width: 24, height: 24),
            path: claudePath,
            fill: .solid(Color(red: 0xD9 / 255, green: 0x77 / 255, blue: 0x57 / 255))
        ),
        "codex": .filled(
            viewBox: CGRect(x: 29.5, y: 30, width: 121, height: 120),
            path: codexPath,
            fill: .currentText
        ),
        "agy": .filled(
            viewBox: CGRect(x: 9.9, y: 11, width: 92, height: 92),
            path: agyPath,
            fill: .agyGradient
        ),
        "shell": .terminalStroke,
    ]

    static func lookup(_ agentID: String) -> Descriptor {
        AgentMark.key(for: agentID).flatMap { table[$0] } ?? .terminalStroke
    }
}

/// Terminal icon on a 24×24 grid (`design/tokens/marks.js` `shell`).
private struct TerminalMarkShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 24
        let sy = rect.height / 24
        var path = Path()
        let box = CGRect(x: rect.minX + 3 * sx, y: rect.minY + 3 * sy, width: 18 * sx, height: 18 * sy)
        path.addRoundedRect(in: box, cornerSize: CGSize(width: 2 * sx, height: 2 * sy))
        path.move(to: CGPoint(x: rect.minX + 7 * sx, y: rect.minY + 11 * sy))
        path.addLine(to: CGPoint(x: rect.minX + 9 * sx, y: rect.minY + 9 * sy))
        path.addLine(to: CGPoint(x: rect.minX + 7 * sx, y: rect.minY + 7 * sy))
        path.move(to: CGPoint(x: rect.minX + 11 * sx, y: rect.minY + 13 * sy))
        path.addLine(to: CGPoint(x: rect.minX + 15 * sx, y: rect.minY + 13 * sy))
        return path
    }
}

/// Pre-parsed SVG vector shape scaled into its layout rect without re-parsing on scroll.
private struct SVGVectorShape: Shape {
    let viewBox: CGRect
    let rawPath: Path

    func path(in rect: CGRect) -> Path {
        let scale = min(rect.width / viewBox.width, rect.height / viewBox.height)
        let dx = rect.midX - viewBox.midX * scale
        let dy = rect.midY - viewBox.midY * scale
        let transform = CGAffineTransform(translationX: dx, y: dy).scaledBy(x: scale, y: scale)
        return rawPath.applying(transform)
    }
}

/// One-shot SVG path parser supporting `M/m/L/l/H/h/V/v/C/c/Z/z` for `marks.js` agent logos.
private enum SVGPathParser {
    static func parse(_ data: String) -> Path {
        var path = Path()
        var current = CGPoint.zero
        var subpathStart = CGPoint.zero
        var cmd: Character = " "
        var index = data.startIndex
        let end = data.endIndex

        func skipSeparators() {
            while index < end
                && (data[index] == " " || data[index] == "," || data[index] == "\n" || data[index] == "\t")
            {
                index = data.index(after: index)
            }
        }

        func readNumber() -> CGFloat? {
            skipSeparators()
            guard index < end else { return nil }
            let start = index
            if data[index] == "+" || data[index] == "-" {
                index = data.index(after: index)
            }
            var hasDot = false
            while index < end {
                let c = data[index]
                if c.isNumber {
                    index = data.index(after: index)
                } else if c == "." && !hasDot {
                    hasDot = true
                    index = data.index(after: index)
                } else {
                    break
                }
            }
            guard index > start, let value = Double(data[start..<index]) else {
                index = start
                return nil
            }
            return CGFloat(value)
        }

        while index < end {
            skipSeparators()
            guard index < end else { break }
            let ch = data[index]
            if ch.isLetter {
                cmd = ch
                index = data.index(after: index)
                if cmd == "Z" || cmd == "z" {
                    path.closeSubpath()
                    current = subpathStart
                    continue
                }
            }

            switch cmd {
            case "M":
                guard let x = readNumber(), let y = readNumber() else { return path }
                current = CGPoint(x: x, y: y)
                subpathStart = current
                path.move(to: current)
                cmd = "L"
            case "m":
                guard let dx = readNumber(), let dy = readNumber() else { return path }
                current = CGPoint(x: current.x + dx, y: current.y + dy)
                subpathStart = current
                path.move(to: current)
                cmd = "l"
            case "L":
                guard let x = readNumber(), let y = readNumber() else { return path }
                current = CGPoint(x: x, y: y)
                path.addLine(to: current)
            case "l":
                guard let dx = readNumber(), let dy = readNumber() else { return path }
                current = CGPoint(x: current.x + dx, y: current.y + dy)
                path.addLine(to: current)
            case "H":
                guard let x = readNumber() else { return path }
                current = CGPoint(x: x, y: current.y)
                path.addLine(to: current)
            case "h":
                guard let dx = readNumber() else { return path }
                current = CGPoint(x: current.x + dx, y: current.y)
                path.addLine(to: current)
            case "V":
                guard let y = readNumber() else { return path }
                current = CGPoint(x: current.x, y: y)
                path.addLine(to: current)
            case "v":
                guard let dy = readNumber() else { return path }
                current = CGPoint(x: current.x, y: current.y + dy)
                path.addLine(to: current)
            case "C":
                guard let x1 = readNumber(), let y1 = readNumber(),
                    let x2 = readNumber(), let y2 = readNumber(),
                    let x = readNumber(), let y = readNumber()
                else { return path }
                current = CGPoint(x: x, y: y)
                path.addCurve(to: current, control1: CGPoint(x: x1, y: y1), control2: CGPoint(x: x2, y: y2))
            case "c":
                guard let dx1 = readNumber(), let dy1 = readNumber(),
                    let dx2 = readNumber(), let dy2 = readNumber(),
                    let dx = readNumber(), let dy = readNumber()
                else { return path }
                let c1 = CGPoint(x: current.x + dx1, y: current.y + dy1)
                let c2 = CGPoint(x: current.x + dx2, y: current.y + dy2)
                current = CGPoint(x: current.x + dx, y: current.y + dy)
                path.addCurve(to: current, control1: c1, control2: c2)
            default:
                return path
            }
        }
        return path
    }
}

enum AgentBadge {
    static func colors(for key: String?) -> (ground: Color, ink: Color) {
        typealias Palette = CoveTheme.Colors
        let table: [String: (Color, Color)] = [
            "claude": (Palette.badgeClaude, Palette.badgeInk),
            "codex": (Palette.badgeCodex, Palette.badgeCodexInk),
            "agy": (Palette.badgeAgy, Palette.badgeInk),
        ]
        return table[key ?? ""] ?? (Palette.badgeShell, Palette.badgeInk)
    }
}
