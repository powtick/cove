import SwiftUI
import UIKit

/// Below a finished turn on iPhone and iPad (components §6 “Reply body” and “Actions on your message”): copy the
/// reply, fork from here and rewind to here, as icons in one compact row. Each icon keeps a tall hit area that hangs
/// below it, so the icons sit close together and the row can sit right under the reply without covering its text.
struct TurnActionsRow: View {
    let markdown: String
    @Binding var copied: Bool
    let onRewind: (() -> Void)?
    let onFork: (() -> Void)?
    /// One box for every symbol, so icons of different heights share a center line.
    @ScaledMetric(relativeTo: .footnote) private var face = CoveTheme.Size.icon

    var body: some View {
        HStack(spacing: 0) {
            if !markdown.isEmpty {
                Button {
                    UIPasteboard.general.string = markdown
                    copied = true
                } label: {
                    Image(systemName: copied ? "checkmark" : "doc.on.doc").frame(width: face, height: face)
                }
                .accessibilityLabel("Copy reply")
                .task(id: copied) {
                    guard copied else { return }
                    try? await Task.sleep(for: .seconds(CoveTheme.Delay.copied))
                    copied = false
                }
            }
            if let onFork {
                Button(action: onFork) {
                    Image(systemName: "arrow.triangle.branch").frame(width: face, height: face)
                }
                .accessibilityLabel("Fork from Here")
            }
            if let onRewind {
                Button(action: onRewind) {
                    Image(systemName: "arrow.uturn.backward").frame(width: face, height: face)
                }
                .accessibilityLabel("Rewind to Here")
            }
        }
        .buttonStyle(TurnActionStyle())
        .font(CoveTheme.Typography.footnote)
        .foregroundStyle(CoveTheme.Colors.text2)
        // The first icon lines up with the reply's left edge, and the row takes the turn's spacing above it.
        .padding(.leading, -CoveTheme.Space.s1)
        .padding(.top, -CoveTheme.Space.s2)
    }
}

/// An icon at the top of its tall hit area, pressed as a round face around the icon. The slot is one icon wide plus
/// `s1` on each side, so neighbouring icons sit close together (components §6 “Reply body”).
private struct TurnActionStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .padding(CoveTheme.Space.s1)
            .background {
                if configuration.isPressed { Circle().fill(CoveTheme.Colors.fill) }
            }
            .frame(minHeight: CoveTheme.Size.hit, alignment: .top)
            .contentShape(Rectangle())
    }
}
