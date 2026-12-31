import CoveKit
import QuickLook
import SwiftUI
import UIKit

/// The open actions on the iPhone (design/files.md §8): Quick Look (the eye), Open (the system's “Open in” sheet,
/// with a generic icon: the phone can't ask for the default app) and Share. Transparent with a hair outline, the
/// same in both appearances. Each works on a private copy that goes when the sheet closes.
struct OpenActionsRow: View {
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
    /// No app on the phone takes the file.
    var unavailable: () -> Void = {}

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
            DispatchQueue.main.async { [weak coordinator = context.coordinator] in
                guard let coordinator, coordinator.controller === controller, self.file?.file === file.file else {
                    return
                }
                coordinator.done()
                unavailable()
            }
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

/// Handing a copy to the iPhone (design/files.md §8): Quick Look, another app, Share. One at a time, from a private
/// copy `fetch` downloads; while it comes the page says so with Cancel, and a cancelled one shows nothing. Quick Look
/// says when it can't show the file; Open says when no app on the phone takes it, and HTML or SVG asks first.
@MainActor @Observable final class FileHandOff {
    enum Action { case look, open, share }

    let name: String
    private let fetch: @MainActor () async -> AttachmentPreviewFile?
    private(set) var busy: Action?
    var look: SharedFile?
    var openIn: SharedFile?
    var share: SharedFile?
    /// A one-line reason something didn't happen, as an alert.
    var notice: LocalizedStringResource?
    private(set) var restricted = false
    /// An HTML or SVG file waiting for “Open” to be confirmed.
    var confirmPage = false
    private var task: Task<Void, Never>?

    init(name: String, fetch: @escaping @MainActor () async -> AttachmentPreviewFile?) {
        self.name = name
        self.fetch = fetch
    }

    func start(_ action: Action, confirmed: Bool = false) {
        guard busy == nil else { return }
        restricted = false
        if action == .open {
            guard FileKind.mayOpen(name) else {
                restricted = true
                notice = "Programs, installers and scripts aren’t opened from Cove."
                return
            }
            if !confirmed, ["html", "htm", "xhtml", "svg"].contains(FileKind.extensionOf(name)) {
                confirmPage = true
                return
            }
        }
        busy = action
        task = Task {
            let copy = await fetch()
            defer { if !Task.isCancelled { busy = nil } }
            guard !Task.isCancelled else { return }
            guard let copy else {
                notice = "Couldn't download the file"
                return
            }
            switch action {
            case .look:
                if QLPreviewController.canPreview(copy.url as NSURL) {
                    look = SharedFile(file: copy)
                } else {
                    notice = "Quick Look can’t show this file."
                }
            case .open: openIn = SharedFile(file: copy)
            case .share: share = SharedFile(file: copy)
            }
        }
    }

    func cancel() {
        task?.cancel()
        task = nil
        busy = nil
    }
}

extension View {
    /// The sheets, the “Open in” menu, the alerts and the progress line of a file's hand-offs.
    func fileHandOff(_ handOff: FileHandOff) -> some View {
        modifier(FileHandOffModifier(handOff: handOff))
    }
}

private struct FileHandOffModifier: ViewModifier {
    @Bindable var handOff: FileHandOff

    func body(content: Content) -> some View {
        content
            .onDisappear { handOff.cancel() }
            .safeAreaInset(edge: .bottom) {
                if handOff.busy != nil {
                    HStack(spacing: CoveTheme.Space.s1) {
                        LoadingBarsView()
                        Text("Downloading…").font(CoveTheme.Typography.footnote).foregroundStyle(CoveTheme.Colors.text2)
                        Spacer(minLength: 0)
                        Button("Cancel") { handOff.cancel() }
                            .buttonStyle(.coveTintedWords)
                            .frame(minHeight: CoveTheme.Size.hit)
                    }
                    .padding(.horizontal, CoveTheme.Space.s2)
                    .background(CoveTheme.Colors.win)
                }
            }
            .sheet(item: $handOff.look) { QuickLookSheet(file: $0.file) }
            .sheet(item: $handOff.share) { SharedFileSheet(file: $0.file) }
            .background(
                OpenInPresenter(file: $handOff.openIn) { handOff.notice = "No app on this iPhone can open this file." }
            )
            .alert(
                Text("Open “\(handOff.name)” in another app?"), isPresented: $handOff.confirmPage
            ) {
                Button("Open") { handOff.start(.open, confirmed: true) }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text(
                    "Only this file is copied, so pictures and styles beside it may be missing. Its scripts may run in the other app, and whatever it loads is requested from this iPhone."
                )
            }
            .alert(
                Text(handOff.notice ?? "Couldn't download the file"),
                isPresented: Binding(get: { handOff.notice != nil }, set: { if !$0 { handOff.notice = nil } })
            ) {
                Button("OK", role: .cancel) {}
            } message: {
                if handOff.restricted {
                    Text("You can still look at it with Quick Look.")
                }
            }
    }
}
