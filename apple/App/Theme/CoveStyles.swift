import SwiftUI

/// Draw selection and press on the same shape. Extra space for touch belongs outside both washes.
struct CovePressStyle<S: Shape>: ButtonStyle {
    let shape: S
    var inset: CGFloat = 0
    var edges: Edge.Set = .all
    var selected = false
    var minimumHit: CGFloat?

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background {
                if selected { shape.fill(CoveTheme.Colors.sel).padding(edges, inset) }
            }
            .overlay {
                if configuration.isPressed {
                    shape.fill(CoveTheme.Colors.fill).padding(edges, inset).allowsHitTesting(false)
                }
            }
            .frame(minWidth: minimumHit, minHeight: minimumHit)
            .contentShape(Rectangle())
    }
}

extension ButtonStyle where Self == CovePressStyle<RoundedRectangle> {
    static var cove: Self { .init(shape: RoundedRectangle(cornerRadius: CoveTheme.Radius.row)) }

    static var coveCard: Self { .init(shape: RoundedRectangle(cornerRadius: CoveTheme.Radius.card)) }

    /// Rows at a surface edge keep the stroke clear, with concentric corners.
    static func coveInset(_ outerRadius: CGFloat, selected: Bool = false) -> Self {
        let inset = CoveTheme.Space.tight
        return .init(shape: RoundedRectangle(cornerRadius: outerRadius - inset), inset: inset, selected: selected)
    }

    /// List cells already have horizontal margins. Leave room above and below for the separators.
    static var coveListRow: Self {
        .init(
            shape: RoundedRectangle(cornerRadius: CoveTheme.Radius.row), inset: CoveTheme.Space.tight, edges: .vertical)
    }
}

extension ButtonStyle where Self == CovePressStyle<Rectangle> {
    /// A whole cell of a card, which cuts it to its corners.
    static var coveCell: Self { .init(shape: Rectangle()) }
}

extension ButtonStyle where Self == CovePressStyle<Capsule> {
    static var covePill: Self { .init(shape: Capsule(), minimumHit: CoveTheme.Size.hit) }
    static var coveInsetPill: Self {
        .init(shape: Capsule(), inset: CoveTheme.Space.tight, minimumHit: CoveTheme.Size.hit)
    }
}

extension ButtonStyle where Self == CovePressStyle<Circle> {
    static var coveCircle: Self { .init(shape: Circle(), minimumHit: CoveTheme.Size.hit) }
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
