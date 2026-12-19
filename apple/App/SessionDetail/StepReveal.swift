import SwiftUI

/// motion.md “Tool row, thinking expanding / collapsing” on iPhone and iPad. A `List` row resized under an
/// animation draws its new content off by half the change and slides it back, so the rows above flicker
/// and the reading line moves. Details therefore take or give back their height at once, and only their
/// content fades: in after opening, out before closing.
@Observable @MainActor
final class StepReveal {
    /// The turn, process group or step whose details are fading, and their opacity.
    private(set) var id: String?
    private(set) var opacity: Double = 1
    /// Set while a closing fade runs; tapping the same row again before it ends keeps the details open.
    @ObservationIgnored private var closingID: String?
    /// Removes the details whose closing fade is running.
    @ObservationIgnored private var finishClosing: (() -> Void)?

    func toggle(_ id: String, in set: Binding<Set<String>>, prepare: PrepareStepToggle, reduceMotion: Bool) {
        if let closingID, closingID != id { finishClosing?() }
        let isOpen = set.wrappedValue.contains(id)
        if reduceMotion {
            closingID = nil
            finishClosing = nil
            prepare.perform(isOpen)
            withTransaction(Self.still) {
                self.id = nil
                opacity = 1
                if isOpen { set.wrappedValue.remove(id) } else { set.wrappedValue.insert(id) }
            }
        } else if isOpen && closingID == id {
            // Tapped again while fading out: fade back in from where the fade is now.
            closingID = nil
            finishClosing = nil
            fadeIn(id)
        } else if isOpen {
            closingID = id
            self.id = id
            finishClosing = { [weak self] in
                guard let self, closingID == id else { return }
                closingID = nil
                finishClosing = nil
                prepare.perform(true)
                withTransaction(Self.still) {
                    set.wrappedValue.remove(id)
                    self.id = nil
                    opacity = 1
                }
            }
            // motion: Tool row, thinking expanding / collapsing
            withAnimation(.easeOut(duration: CoveTheme.Motion.quick)) {
                opacity = 0
            } completion: { [weak self] in
                guard let self, closingID == id else { return }
                finishClosing?()
            }
        } else {
            prepare.perform(false)
            withTransaction(Self.still) {
                self.id = id
                opacity = 0
                set.wrappedValue.insert(id)
            }
            // Start from the first frame drawn at zero, after the list has taken the new height.
            Task { @MainActor [weak self] in self?.fadeIn(id) }
        }
    }

    private func fadeIn(_ id: String) {
        guard self.id == id else { return }
        // motion: Tool row, thinking expanding / collapsing
        withAnimation(.easeOut(duration: CoveTheme.Motion.quick)) {
            opacity = 1
        } completion: { [weak self] in
            guard let self, self.id == id, closingID == nil else { return }
            self.id = nil
        }
    }

    private static var still: Transaction {
        var transaction = Transaction()
        transaction.disablesAnimations = true
        return transaction
    }
}

extension View {
    /// Details of `id` that open and close in place (`StepReveal`); nil for content that never folds.
    func stepReveal(_ id: String?) -> some View {
        modifier(StepRevealOpacity(id: id))
    }
}

private struct StepRevealOpacity: ViewModifier {
    @Environment(StepReveal.self) private var reveal: StepReveal?
    let id: String?

    func body(content: Content) -> some View {
        // motion: Tool row, thinking expanding / collapsing
        content.opacity(reveal.map { $0.id == id ? $0.opacity : 1 } ?? 1)
    }
}
