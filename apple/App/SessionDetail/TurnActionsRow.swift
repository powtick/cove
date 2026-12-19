import SwiftUI
import UIKit

/// Below a finished turn on iPhone and iPad (components §6 “Reply body” and “Actions on your message”): copy the
/// reply, rewind to here and fork from here, as icons in one row. Each keeps a full hit area that hangs below its
/// icon, so the row can sit right under the reply without covering any of its text.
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
            if let onRewind {
                Button(action: onRewind) {
                    Image(systemName: "arrow.uturn.backward").frame(width: face, height: face)
                }
                .accessibilityLabel("Rewind to Here")
            }
            if let onFork {
                Button(action: onFork) {
                    Image(systemName: "arrow.triangle.branch").frame(width: face, height: face)
                }
                .accessibilityLabel("Fork from Here")
            }
        }
        .buttonStyle(TurnActionStyle())
        .font(CoveTheme.Typography.footnote)
        .foregroundStyle(CoveTheme.Colors.text2)
        // The first icon lines up with the reply's left edge, and the row takes the turn's spacing above it.
        .padding(.leading, -CoveTheme.Space.s1Half)
        .padding(.top, -CoveTheme.Space.s2)
    }
}

/// An icon at the top of a full hit area (verification H7), pressed as a round face around the icon.
private struct TurnActionStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .padding(CoveTheme.Space.s1)
            .background {
                if configuration.isPressed { Circle().fill(CoveTheme.Colors.fill) }
            }
            .frame(minWidth: CoveTheme.Size.hit, minHeight: CoveTheme.Size.hit, alignment: .top)
            .contentShape(Rectangle())
    }
}
