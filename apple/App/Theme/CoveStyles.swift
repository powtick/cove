import SwiftUI

/// Selection and press on the same shape. Extra space for touch belongs outside both washes. For a menu's label, which
/// SwiftUI presses itself; a button takes `CoveButtonStyle`, which also answers a tap too short to be a press.
struct CovePressStyle<S: Shape>: ButtonStyle {
    let shape: S
    /// From the label's edges to the wash's; negative reaches out beyond the label.
    var insets = EdgeInsets()
    var selected = false
    var minimumHit: CGFloat?
    /// For a face at the top of a hit area that is only taller than it.
    var minimumHeight: CGFloat?
    /// A face of its own is dimmed as well: on the accent the wash alone does not show.
    var dims = false
    var lit = false
    var grouped = false

    func makeBody(configuration: Configuration) -> some View {
        PressedFace(style: self, lit: lit || configuration.isPressed) { configuration.label }
    }
}

private struct PressedFace<S: Shape, Label: View>: View {
    let style: CovePressStyle<S>
    let lit: Bool
    @ViewBuilder let label: Label
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        label
            .opacity(lit && style.dims ? CoveTheme.Opacity.subtle : 1)
            .background {
                if style.selected { wash(CoveTheme.Colors.sel) }
            }
            .overlay {
                wash(CoveTheme.Colors.press, visible: lit)
                    .allowsHitTesting(false)
            }
            // motion: Press on iPhone and iPad
            .animation(lit || reduceMotion ? nil : .easeOut(duration: CoveTheme.Motion.base), value: lit)
            .frame(minWidth: style.minimumHit, minHeight: style.minimumHit)
            .frame(minHeight: style.minimumHeight, alignment: .top)
            .contentShape(Rectangle())
    }

    @ViewBuilder private func wash(_ color: Color, visible: Bool = true) -> some View {
        if style.grouped {
            GroupedRowWash(color: color, visible: visible)
        } else {
            style.shape.fill(color).padding(style.insets).opacity(visible ? 1 : 0)
        }
    }
}

/// List and Form own the margins, corner mask and separators. Measure the content view in
/// the label's coordinates, keeping the wash in SwiftUI so it follows taps and swipes.
private struct GroupedRowWash: View {
    let color: Color
    let visible: Bool
    @State private var padding = EdgeInsets()

    var body: some View {
        color.padding(padding)
            .opacity(visible ? 1 : 0)
            .background(CellMargins(padding: $padding))
    }
}

private struct CellMargins: UIViewRepresentable {
    @Binding var padding: EdgeInsets

    final class Probe: UIView {
        var report: ((EdgeInsets) -> Void)?

        override func layoutSubviews() {
            super.layoutSubviews()
            var ancestor = superview
            while let view = ancestor {
                if let cell = view as? UICollectionViewCell {
                    let content = cell.contentView
                    let frame = convert(content.bounds, from: content)
                    guard !bounds.isEmpty, !frame.isEmpty else { return }
                    let rtl = effectiveUserInterfaceLayoutDirection == .rightToLeft
                    let left = frame.minX - bounds.minX
                    let right = bounds.maxX - frame.maxX
                    let insets = EdgeInsets(
                        top: frame.minY - bounds.minY, leading: rtl ? right : left,
                        bottom: bounds.maxY - frame.maxY, trailing: rtl ? left : right)
                    DispatchQueue.main.async { [weak self] in self?.report?(insets) }
                    return
                }
                ancestor = view.superview
            }
        }
    }

    func makeUIView(context: Context) -> Probe {
        let view = Probe()
        view.isUserInteractionEnabled = false
        return view
    }

    func updateUIView(_ view: Probe, context: Context) {
        view.report = { if padding != $0 { padding = $0 } }
    }
}

/// A button lights up when it is touched and fades once it is let go. In a list or a scroll view a quick tap never
/// presses it, so it is lit as its action runs; the action does not wait.
struct CoveButtonStyle<S: Shape>: PrimitiveButtonStyle {
    var look: CovePressStyle<S>

    func makeBody(configuration: Configuration) -> some View { Lit(look: look, configuration: configuration) }

    private struct Lit: View {
        let look: CovePressStyle<S>
        let configuration: Configuration
        @State private var taps = 0
        @State private var lit = false

        private var style: CovePressStyle<S> {
            var style = look
            style.lit = lit
            return style
        }

        var body: some View {
            Button(role: configuration.role) {
                lit = true
                taps += 1
                configuration.trigger()
            } label: {
                configuration.label
            }
            .buttonStyle(style)
            .task(id: taps) {
                guard lit, (try? await Task.sleep(for: .seconds(CoveTheme.Motion.quick))) != nil else { return }
                lit = false
            }
        }
    }
}

extension PrimitiveButtonStyle where Self == CoveButtonStyle<RoundedRectangle> {
    static var cove: Self { .init(look: .init(shape: RoundedRectangle(cornerRadius: CoveTheme.Radius.row))) }

    static var coveCard: Self { coveSurface(CoveTheme.Radius.card) }

    static func coveSurface(_ radius: CGFloat, selected: Bool = false) -> Self {
        .init(look: .init(shape: RoundedRectangle(cornerRadius: radius), selected: selected))
    }

    /// Rows at a surface edge keep the stroke clear, with concentric corners.
    static func coveInset(_ outerRadius: CGFloat, selected: Bool = false) -> Self {
        let inset = CoveTheme.Space.tight
        return .init(
            look: .init(
                shape: RoundedRectangle(cornerRadius: outerRadius - inset),
                insets: EdgeInsets(top: inset, leading: inset, bottom: inset, trailing: inset), selected: selected))
    }

    /// The wash of a list's row stands within the cell: clear of the separators, and with the words not at its edge.
    static var coveListRow: Self { coveListRow(selected: false) }

    static func coveListRow(selected: Bool) -> Self {
        .init(
            look: .init(
                shape: RoundedRectangle(cornerRadius: CoveTheme.Radius.row),
                insets: EdgeInsets(
                    top: CoveTheme.Space.tight, leading: -CoveTheme.Space.s1, bottom: CoveTheme.Space.tight,
                    trailing: -CoveTheme.Space.s1), selected: selected))
    }
}

extension PrimitiveButtonStyle where Self == CoveButtonStyle<Rectangle> {
    /// A cell that owns its entire surface. Its clipping shape supplies the corners.
    static func coveCell(selected: Bool) -> Self {
        .init(look: .init(shape: Rectangle(), selected: selected))
    }
}

extension PrimitiveButtonStyle where Self == CoveButtonStyle<Capsule> {
    static var covePill: Self {
        .init(look: .init(shape: Capsule(), minimumHit: CoveTheme.Size.hit, dims: true))
    }
    static var coveInsetPill: Self {
        let inset = CoveTheme.Space.tight
        return .init(
            look: .init(
                shape: Capsule(), insets: EdgeInsets(top: inset, leading: inset, bottom: inset, trailing: inset),
                minimumHit: CoveTheme.Size.hit, dims: true))
    }
}

extension PrimitiveButtonStyle where Self == CoveButtonStyle<Circle> {
    static var coveCircle: Self {
        .init(look: .init(shape: Circle(), minimumHit: CoveTheme.Size.hit, dims: true))
    }
}

extension ButtonStyle where Self == CovePressStyle<Circle> {
    static var coveMenuCircle: Self { .init(shape: Circle(), minimumHit: CoveTheme.Size.hit) }
}

/// Buttons the system would draw: in a list or beside a text. They keep its look (`tinted`: the tint, red where it
/// destroys, grey while it can't be pressed) and take the press of the others.
struct CoveSystemStyle: PrimitiveButtonStyle {
    let tinted: Bool
    enum Placement { case words, plain, grouped }
    let placement: Placement
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        Button(role: configuration.role, action: configuration.trigger) {
            Group {
                if tinted {
                    configuration.label.foregroundStyle(ink(configuration.role))
                } else {
                    configuration.label
                }
            }
            .frame(maxWidth: placement == .words ? nil : .infinity, alignment: .leading)
        }
        .buttonStyle(CoveButtonStyle(look: look))
    }

    private func ink(_ role: ButtonRole?) -> AnyShapeStyle {
        guard enabled else { return AnyShapeStyle(.tertiary) }
        return role == .destructive ? AnyShapeStyle(CoveTheme.Colors.err) : AnyShapeStyle(.tint)
    }

    var look: CovePressStyle<RoundedRectangle> {
        let row = placement != .words
        let out = row ? -CoveTheme.Space.s1 : -CoveTheme.Space.tight
        return .init(
            shape: RoundedRectangle(cornerRadius: row ? CoveTheme.Radius.row : CoveTheme.Radius.item),
            insets: EdgeInsets(top: out, leading: out, bottom: out, trailing: out), grouped: placement == .grouped)
    }
}

extension PrimitiveButtonStyle where Self == CoveSystemStyle {
    /// Words or a small mark in a line of text, in the colors they have.
    static var coveWords: Self { .init(tinted: false, placement: .words) }
    static var coveTintedWords: Self { .init(tinted: true, placement: .words) }
    static var covePlainRow: Self { .init(tinted: false, placement: .plain) }
    static var covePlainTintedRow: Self { .init(tinted: true, placement: .plain) }
    /// A whole row in a grouped list or form.
    static var coveLabelRow: Self { .init(tinted: false, placement: .grouped) }
    static var coveTintedRow: Self { .init(tinted: true, placement: .grouped) }
}

extension CoveTheme.Size {
    /// Side length of a circular icon button face that grows with Dynamic Type without shrinking below `minimum`.
    static func iconFace(minimum: CGFloat, scaledIcon: CGFloat) -> CGFloat {
        max(minimum, scaledIcon + CoveTheme.Space.s1Half)
    }
}

/// Let the circular face grow with its symbol without shrinking the default touch target.
private struct IconFrame: ViewModifier {
    let minimum: CGFloat
    @ScaledMetric(relativeTo: .body) private var icon = CoveTheme.Size.icon

    func body(content: Content) -> some View {
        let side = CoveTheme.Size.iconFace(minimum: minimum, scaledIcon: icon)
        content.frame(width: side, height: side)
    }
}

extension View {
    func coveIconFrame(_ minimum: CGFloat) -> some View {
        modifier(IconFrame(minimum: minimum))
    }

    /// `raised` (foundations §Materials and elevation): small blocks in the conversation, on `surface` with a hairline and a
    /// very light shadow (radius 2, down 1, 4%); dark reads its height from the lighter face.
    func coveRaised(cornerRadius: CGFloat) -> some View {
        let shape = RoundedRectangle(cornerRadius: cornerRadius)
        return background {
            shape.fill(CoveTheme.Colors.surface)
                .shadow(color: CoveTheme.Colors.shadow, radius: CoveTheme.Size.raisedShadow, y: CoveTheme.Size.stroke)
        }
        .overlay {
            shape.strokeBorder(CoveTheme.Colors.hair2, lineWidth: CoveTheme.Size.hairline)
                .allowsHitTesting(false)
        }
    }

    /// `dock` (foundations §Materials and elevation): the bottom area's boxes on Liquid Glass, `surface` when transparency is
    /// reduced; the hairline darkens to `lineStrong` while the box has focus.
    func coveDock(cornerRadius: CGFloat, focused: Bool = false) -> some View {
        modifier(DockSurface(cornerRadius: cornerRadius, focused: focused))
    }

    /// The line a running turn writes at the end of the conversation: a highlight sweeps over its words.
    func coveShimmer() -> some View {
        modifier(ShimmerText())
    }
}

private struct DockSurface: ViewModifier {
    let cornerRadius: CGFloat
    let focused: Bool
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: cornerRadius)
        Group {
            if reduceTransparency {
                content.background(CoveTheme.Colors.surface, in: shape)
            } else {
                content.glassEffect(.regular, in: shape)
            }
        }
        .overlay {
            shape.strokeBorder(
                focused ? CoveTheme.Colors.lineStrong : CoveTheme.Colors.hair,
                lineWidth: CoveTheme.Size.hairline
            )
            .allowsHitTesting(false)
        }
    }
}

/// `duration.shimmer`, evenly (foundations §Colors “Running must move”): a `text` band passes over `text3` words from left
/// to right; with Reduce Motion the words stand still in `text2`.
private struct ShimmerText: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        if reduceMotion {
            content.foregroundStyle(CoveTheme.Colors.text2)
        } else {
            // motion: Working shimmer
            TimelineView(.animation) { context in
                let cycle = CoveTheme.Motion.shimmer
                let phase = context.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: cycle) / cycle
                let center = ShimmerBand.start + (ShimmerBand.end - ShimmerBand.start) * phase
                content.foregroundStyle(
                    LinearGradient(
                        colors: [CoveTheme.Colors.text3, CoveTheme.Colors.text, CoveTheme.Colors.text3],
                        startPoint: UnitPoint(x: center - ShimmerBand.half, y: ShimmerBand.mid),
                        endPoint: UnitPoint(x: center + ShimmerBand.half, y: ShimmerBand.mid)
                    )
                )
            }
        }
    }
}

/// Where the shimmer's band starts and ends, in the text's own width (the CSS sweeps a 250% gradient).
private enum ShimmerBand {
    static let start: Double = -0.3
    static let end: Double = 1.3
    static let half: Double = 0.2
    static let mid: Double = 0.5
}

/// Running is a three-quarter arc turning once per `duration.spin` in `run` (foundations §Colors “Running must move”,
/// motion “Running spinner”); a still arc with Reduce Motion.
struct RunningSpinner: View {
    let size: CGFloat
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        // motion: Running spinner
        TimelineView(.animation(paused: reduceMotion)) { context in
            let turn = CoveTheme.Motion.spin
            let phase =
                reduceMotion
                ? 0 : context.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: turn) / turn
            Circle()
                .inset(by: CoveTheme.Size.dotRing / 2)
                .trim(from: 0, to: 0.75)
                .stroke(CoveTheme.Colors.run, lineWidth: CoveTheme.Size.dotRing)
                .frame(width: size, height: size)
                .rotationEffect(.degrees(360 * phase))
        }
        .accessibilityHidden(true)
    }
}

/// Keeps scrolling text clear of the bottom controls while fading out their upper edge.
struct CoveBottomFade: View {
    var body: some View {
        VStack(spacing: 0) {
            LinearGradient(
                colors: [CoveTheme.Colors.win.opacity(0), CoveTheme.Colors.win],
                startPoint: .top,
                endPoint: .bottom
            )
            .frame(height: CoveTheme.Size.fade)
            CoveTheme.Colors.win
        }
        .padding(.top, -CoveTheme.Size.fade)
        .ignoresSafeArea(edges: .bottom)
        .allowsHitTesting(false)
    }
}
