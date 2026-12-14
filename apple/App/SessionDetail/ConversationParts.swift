import SwiftUI

/// Back to the end of the conversation (components §6): a `jump` round button on `surface` at `pop` height,
/// centred above the bottom area while you are away from the end; a `text` dot on it when output arrived.
struct JumpToEndButton: View {
    let hasNewOutput: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: "arrow.down")
                .font(CoveTheme.Typography.subheadlineSemibold)
                .foregroundStyle(CoveTheme.Colors.text)
                .coveIconFrame(CoveTheme.Size.jump)
                .background {
                    Circle().fill(CoveTheme.Colors.surface)
                        .shadow(
                            color: CoveTheme.Colors.popShadow,
                            radius: CoveTheme.Size.popShadow, y: CoveTheme.Size.popShadowY)
                }
                .overlay {
                    Circle().strokeBorder(CoveTheme.Colors.hair, lineWidth: CoveTheme.Size.hairline)
                }
                .overlay(alignment: .topTrailing) {
                    if hasNewOutput {
                        Circle()
                            .fill(CoveTheme.Colors.text)
                            .frame(width: CoveTheme.Size.dotSmall, height: CoveTheme.Size.dotSmall)
                    }
                }
        }
        .buttonStyle(.coveInsetPill)
        .accessibilityLabel("Jump to bottom")
    }
}

/// Something that takes longer than `delay.load` (states.md §3): three still `fill` bars where the text will be,
/// 60%, 85% and 40% wide, a `chat` line high. No spinner, no pulse; nothing at all before the delay.
struct LoadingBarsView: View {
    @ScaledMetric(relativeTo: .body) private var lineHeight = CoveTheme.Chat.lineHeight
    @State private var shows = false

    var body: some View {
        // Laid out from the start so the delay has something to run on and nothing moves when the bars show.
        VStack(alignment: .leading, spacing: CoveTheme.Space.s1) {
            ForEach(LoadingBars.widths, id: \.self) { fraction in
                RoundedRectangle(cornerRadius: CoveTheme.Radius.item)
                    .fill(CoveTheme.Colors.fill)
                    .frame(height: lineHeight)
                    .containerRelativeFrame(.horizontal, alignment: .leading) { width, _ in width * fraction }
            }
        }
        .opacity(shows ? 1 : 0)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityHidden(true)
        .task {
            try? await Task.sleep(for: .seconds(CoveTheme.Delay.load))
            shows = true
        }
    }
}

private enum LoadingBars {
    static let widths: [CGFloat] = [0.6, 0.85, 0.4]
}
