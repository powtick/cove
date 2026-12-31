import SwiftUI
import UIKit

/// Hold-to-lift drag gesture for home list reordering (components §1 “Order and pins”).
///
/// Wraps UIKit's `UILongPressGestureRecognizer` instead of SwiftUI's `LongPressGesture`:
/// on iOS 26+, a SwiftUI `LongPressGesture` attached to `List` rows prevents the list's
/// scroll pan recognizer from starting, blocking vertical scrolling whenever a swipe begins
/// on a row.
struct LiftDragGesture: UIGestureRecognizerRepresentable {
    let enabled: Bool
    let minimumDuration: TimeInterval
    /// A grouped cell has its own SwiftUI coordinate space. Read its origin once at lift.
    var sourceTop: (@MainActor () -> CGFloat)? = nil
    let onBegan: @MainActor (CGFloat) -> Void
    let onChanged: @MainActor (CGFloat) -> Void
    let onEnded: @MainActor () -> Void
    let onCancelled: @MainActor () -> Void

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

    func makeUIGestureRecognizer(context: Context) -> UILongPressGestureRecognizer {
        let recognizer = UILongPressGestureRecognizer()
        recognizer.minimumPressDuration = minimumDuration
        // Default 10pt allowableMovement lets an immediate swipe fail the long press so scrolling wins.
        recognizer.cancelsTouchesInView = false
        recognizer.delaysTouchesBegan = false
        recognizer.isEnabled = enabled
        recognizer.delegate = context.coordinator
        return recognizer
    }

    func updateUIGestureRecognizer(_ recognizer: UILongPressGestureRecognizer, context: Context) {
        recognizer.minimumPressDuration = minimumDuration
        recognizer.isEnabled = enabled
    }

    func handleUIGestureRecognizerAction(_ recognizer: UILongPressGestureRecognizer, context: Context) {
        switch recognizer.state {
        case .began:
            if let sourceTop {
                let y = sourceTop() + context.converter.location(in: .local).y
                context.coordinator.origin = recognizer.location(in: nil).y - y
                onBegan(y)
            } else {
                context.coordinator.origin = nil
                onBegan(context.converter.location(in: .named(ListReorder.space)).y)
            }
        case .changed:
            // A list can move the recognizer's own section under the finger. Its presentation
            // transform must never feed back into the next slot calculation.
            if let origin = context.coordinator.origin {
                onChanged(recognizer.location(in: nil).y - origin)
            } else {
                onChanged(context.converter.location(in: .named(ListReorder.space)).y)
            }
        case .ended:
            onEnded()
        case .cancelled:
            onCancelled()
        default:
            break
        }
    }

    @MainActor
    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        var origin: CGFloat?

        /// Recognizes simultaneously with the list's pan gesture so holding isn't aborted by
        /// small motion; once lifted, `.scrollDisabled(reorder.lift != nil)` keeps the list still.
        func gestureRecognizer(
            _ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer
        ) -> Bool { true }
    }
}
