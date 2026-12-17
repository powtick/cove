import CoveKit
import SwiftUI

/// Stable one-based row IDs keep wrapped lines anchored through a disk refresh.
struct SessionFilePreview: View {
    let file: SessionFileDocument
    let text: SessionFileText
    /// The language it is colored in (`FileKind`'s key, or the one picked in the menu); nil for plain text.
    let language: String?
    @Environment(\.colorScheme) private var scheme
    @State private var opened: FileChanges.Mark?
    @State private var positioned = false
    @State private var highlighted: [AttributedString]?

    private struct HighlightKey: Equatable {
        let version: String?
        let dark: Bool
        let language: String?
    }

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
                    ForEach(text.lines.indices, id: \.self) { index in
                        line(index, mark: file.changes.mark(at: index + 1))
                            .id(index)
                    }
                    if file.hasMore && file.failure == nil && file.session.filesOnline {
                        LoadingBarsView()
                            .task(id: file.loadedBytes) { await file.readMore() }
                    }
                }
                .font(CoveTheme.Typography.code)
                .textSelection(.enabled)
                .padding(.trailing, CoveTheme.Space.s2)
                .padding(.vertical, CoveTheme.Space.s1)
            }
            .onChange(of: text.lines.count, initial: true) {
                guard !positioned, let line = file.link.line, text.lines.indices.contains(line - 1) else { return }
                positioned = true
                proxy.scrollTo(line - 1, anchor: .top)
            }
        }
        .onChange(of: file.version) { opened = nil }
        .task(id: HighlightKey(version: file.version, dark: scheme == .dark, language: language), priority: .utility) {
            highlighted = nil
            guard let source = text.highlightSource,
                let language = MarkdownOutline.highlightLanguage(language, code: source, streaming: false),
                let result = await SyntaxText.highlight(source, language: language, dark: scheme == .dark),
                !Task.isCancelled
            else { return }
            highlighted = text.highlightedLines(result)
        }
    }

    @ViewBuilder
    private func line(_ index: Int, mark: FileChanges.Mark?) -> some View {
        let number = index + 1
        VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
            HStack(alignment: .firstTextBaseline, spacing: CoveTheme.Space.s1) {
                Text(verbatim: String(number))
                    .foregroundStyle(CoveTheme.Colors.text3)
                    .frame(minWidth: CoveTheme.Size.hit, alignment: .trailing)
                    .padding(.trailing, CoveTheme.Space.s1)
                    .overlay(alignment: .trailing) {
                        if let mark {
                            Button {
                                opened = opened == mark ? nil : mark
                            } label: {
                                Color.clear.frame(width: CoveTheme.Size.hit, height: CoveTheme.Size.hit)
                                    .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel(
                                opened == mark
                                    ? String(localized: "Close comparison")
                                    : String(localized: "Compare line \(number)"))
                        }
                    }
                sourceLine(index)
                    .foregroundStyle(CoveTheme.Colors.text)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .overlay(alignment: .leading) {
                if let mark {
                    gutter(mark)
                        .padding(.leading, CoveTheme.Size.hit + CoveTheme.Space.s1)
                        .allowsHitTesting(false)
                }
            }
            if let mark, opened == mark, mark.lines.upperBound == number,
                file.changes.diffs.indices.contains(mark.hunk)
            {
                UnifiedDiffView(diff: file.changes.diffs[mark.hunk], maxLines: nil, close: { opened = nil })
                    .padding(.leading, CoveTheme.Space.s2)
            }
        }
    }

    @ViewBuilder
    private func sourceLine(_ index: Int) -> some View {
        if let highlighted, highlighted.indices.contains(index) {
            Text(highlighted[index])
        } else if text.highlightSource == nil {
            // The lazy stack only highlights visible rows when the full source exceeds the renderer budget.
            SyntaxText(code: text.lines[index], language: language, streaming: false)
        } else {
            Text(verbatim: text.lines[index])
        }
    }

    @ViewBuilder
    private func gutter(_ mark: FileChanges.Mark) -> some View {
        if mark.kind == .removed {
            Image(systemName: "arrowtriangle.right.fill")
                .font(CoveTheme.Typography.footnote)
                .foregroundStyle(CoveTheme.Colors.text3)
                .frame(maxHeight: .infinity, alignment: mark.beforeFirst ? .top : .bottom)
                .offset(y: mark.beforeFirst ? -CoveTheme.Space.s1 : CoveTheme.Space.s1)
                .accessibilityHidden(true)
        } else {
            Rectangle()
                .fill(mark.kind == .added ? CoveTheme.Colors.gitAdd : CoveTheme.Colors.gitMod)
                .frame(width: CoveTheme.Size.gitMark)
                .padding(.vertical, -CoveTheme.Space.tight / 2)
        }
    }
}
