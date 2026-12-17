import CoveKit
import QuickLook
import SwiftUI
import UIKit

/// The open actions on the iPhone (design/files.md §8): Quick Look (the eye), Open (the system's “Open in” sheet,
/// with a generic icon: the phone can't ask for the default app) and Share. Transparent with a hair outline, the
/// same in both appearances. Each works on a private copy that goes when the sheet closes.
struct OpenActionsRow: View {
    let canOpen: Bool
    let look: () -> Void
    let open: () -> Void
    let share: () -> Void

    var body: some View {
        HStack(spacing: CoveTheme.Space.s1) {
            Button(action: look) {
                Image(systemName: "eye").frame(width: CoveTheme.Size.hit, height: CoveTheme.Size.hit)
            }
            .accessibilityLabel(Text("Quick Look"))
            .buttonStyle(OutlinedActionStyle())
            Button(action: open) {
                Label("Open", systemImage: "arrow.up.forward.app")
                    .padding(.horizontal, CoveTheme.Space.s1Half)
                    .frame(minHeight: CoveTheme.Size.hit)
            }
            .buttonStyle(OutlinedActionStyle())
            .disabled(!canOpen)
            Button(action: share) {
                Image(systemName: "square.and.arrow.up").frame(width: CoveTheme.Size.hit, height: CoveTheme.Size.hit)
            }
            .accessibilityLabel(Text("Share"))
            .buttonStyle(OutlinedActionStyle())
        }
        .font(CoveTheme.Typography.subheadlineMedium)
    }
}

/// No fill, a hair outline; pressed, the faint fill.
private struct OutlinedActionStyle: ButtonStyle {
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .foregroundStyle(CoveTheme.Colors.text)
            .background(configuration.isPressed ? CoveTheme.Colors.fill : .clear, in: Capsule())
            .overlay(Capsule().strokeBorder(CoveTheme.Colors.hair, lineWidth: CoveTheme.Size.hairline * 2))
            .contentShape(Capsule())
            .opacity(enabled ? 1 : CoveTheme.Opacity.disabled)
    }
}

/// System Quick Look on a private copy, closed with its own Done.
struct QuickLookSheet: View {
    let file: AttachmentPreviewFile
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            SystemFilePreview(file: file)
                .ignoresSafeArea(edges: .bottom)
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
                }
        }
    }
}

/// Presents the system's “Open in” sheet for a private copy while `file` is set, and clears it when the sheet goes.
struct OpenInPresenter: UIViewRepresentable {
    @Binding var file: SharedFile?

    func makeCoordinator() -> Coordinator { Coordinator() }
    func makeUIView(context: Context) -> UIView { UIView() }

    func updateUIView(_ view: UIView, context: Context) {
        context.coordinator.clear = { file = nil }
        guard let file, context.coordinator.shown !== file.file else { return }
        context.coordinator.shown = file.file
        let controller = UIDocumentInteractionController(url: file.file.url)
        controller.delegate = context.coordinator
        context.coordinator.controller = controller
        if !controller.presentOpenInMenu(from: view.bounds, in: view, animated: true) {
            context.coordinator.done()
        }
    }

    @MainActor final class Coordinator: NSObject, UIDocumentInteractionControllerDelegate {
        var controller: UIDocumentInteractionController?
        var shown: AttachmentPreviewFile?
        var clear: () -> Void = {}

        func done() {
            controller = nil
            shown = nil
            clear()
        }

        nonisolated func documentInteractionControllerDidDismissOpenInMenu(
            _ controller: UIDocumentInteractionController
        ) {
            MainActor.assumeIsolated { done() }
        }
    }
}
