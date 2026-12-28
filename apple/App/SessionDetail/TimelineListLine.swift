import CoveKit
import SwiftUI
import UIKit

/// A List reports its full bounds as containerSize, including the space under the title and bottom area.
extension TimelineViewport {
    init(_ geometry: ScrollGeometry) {
        self.init(
            top: geometry.contentOffset.y + geometry.contentInsets.top,
            leading: geometry.contentOffset.x + geometry.contentInsets.leading,
            height: geometry.containerSize.height - geometry.contentInsets.top - geometry.contentInsets.bottom,
            contentHeight: geometry.contentSize.height)
    }

    @MainActor init(_ list: UIScrollView) {
        let insets = list.adjustedContentInset
        self.init(
            top: list.contentOffset.y + insets.top, leading: list.contentOffset.x + insets.left,
            height: list.bounds.height - insets.top - insets.bottom, contentHeight: list.contentSize.height)
    }
}

/// List supports reading scroll geometry and phases, but ignores ScrollPosition writes. ScrollViewReader
/// brings a turn on screen by ID. A transparent background gives us the actual line in the list's coordinates
/// and access to its scroll view for the signed offset within a turn. Leave the list's delegate to SwiftUI.
struct TimelineListLine: UIViewRepresentable {
    let scroll: TimelineListScroll
    let id: String
    /// A line inside a turn, a receipt or the start of the final answer, rather than the top of its row.
    var inRow = false

    final class Line: UIView {
        weak var scroll: TimelineListScroll?
        var id = ""
        var inRow = false

        override func didMoveToWindow() {
            super.didMoveToWindow()
            guard window != nil else { return }
            var ancestor = superview
            while let view = ancestor {
                if let list = view as? UIScrollView {
                    scroll?.attach(list, line: self)
                    return
                }
                ancestor = view.superview
            }
        }
    }

    func makeUIView(context: Context) -> Line {
        let view = Line()
        updateUIView(view, context: context)
        view.isUserInteractionEnabled = false
        return view
    }

    func updateUIView(_ view: Line, context: Context) {
        view.scroll = scroll
        view.id = id
        view.inRow = inRow
    }
}
