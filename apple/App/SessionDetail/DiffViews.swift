import CoveKit
import SwiftUI

/// Compact `+added −removed` semantic diff counts pill.
struct DiffCountsBadge: View {
    let added: Int
    let removed: Int

    var body: some View {
        HStack(spacing: CoveTheme.Space.tight) {
            if added > 0 {
                Text("+\(added)")
                    .foregroundStyle(CoveTheme.Colors.diffAdd)
            }
            if removed > 0 {
                Text("−\(removed)")
                    .foregroundStyle(CoveTheme.Colors.diffDel)
            }
        }
        .font(CoveTheme.Typography.footnote)
        .monospacedDigit()
    }
}

/// Numbered unified diff block (`design/components.md` §6).
struct UnifiedDiffView: View {
    let diff: TimelineDiff
    let maxLines: Int?
    var fetching = false
    var close: (() -> Void)?

    var body: some View {
        let displayed = maxLines.map { Array(diff.lines.prefix($0)) } ?? diff.lines
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: CoveTheme.Space.s1) {
                Text(diff.path)
                    .font(CoveTheme.Typography.codeBold)
                    .foregroundStyle(CoveTheme.Colors.text)
                    .lineLimit(1)
                    .truncationMode(.middle)
                    .strikethrough(diff.changeKind == "delete")
                Spacer(minLength: 0)
                if !fetching {
                    if diff.isTruncated {
                        Text("Partial content")
                            .font(CoveTheme.Typography.footnote)
                            .foregroundStyle(CoveTheme.Colors.text2)
                    } else {
                        DiffCountsBadge(added: diff.addedCount, removed: diff.removedCount)
                            .fixedSize()
                    }
                }
                if let close {
                    Button(action: close) {
                        Image(systemName: "xmark").frame(width: CoveTheme.Size.hit, height: CoveTheme.Size.hit)
                    }
                    .buttonStyle(.coveCircle)
                    .keyboardShortcut(.cancelAction)
                    .accessibilityLabel("Close comparison")
                }
            }
            .padding(.horizontal, CoveTheme.Space.codeX)
            .padding(.vertical, CoveTheme.Space.s1)
            .background(CoveTheme.Colors.fill2)

            ScrollView(.horizontal, showsIndicators: false) {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(displayed) { line in
                        HStack(alignment: .firstTextBaseline, spacing: CoveTheme.Space.s1) {
                            Text(line.lineNumber)
                                .font(CoveTheme.Typography.code)
                                .monospacedDigit()
                                .foregroundStyle(
                                    line.kind == .context ? CoveTheme.Colors.text3 : CoveTheme.Colors.text2
                                )
                                .frame(minWidth: CoveTheme.Size.diffGutter, alignment: .trailing)

                            Text(line.sign)
                                .font(CoveTheme.Typography.code)
                                .foregroundStyle(signColor(line.kind))

                            Text(line.text)
                                .font(CoveTheme.Typography.code)
                                .foregroundStyle(textColor(line.kind))
                                .fixedSize(horizontal: true, vertical: false)
                        }
                        .padding(.horizontal, CoveTheme.Space.s1)
                        .padding(.vertical, CoveTheme.Size.hairline)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(rowBackground(line.kind))
                        .accessibilityElement(children: .combine)
                    }
                }
                .textSelection(.enabled)
            }
        }
        .background(CoveTheme.Colors.fill, in: RoundedRectangle(cornerRadius: CoveTheme.Radius.row))
        .overlay {
            RoundedRectangle(cornerRadius: CoveTheme.Radius.row)
                .strokeBorder(CoveTheme.Colors.hair, lineWidth: CoveTheme.Size.hairline)
        }
    }

    private func rowBackground(_ kind: TimelineDiffLine.Kind) -> Color {
        switch kind {
        case .added: CoveTheme.Colors.diffAddBg
        case .removed: CoveTheme.Colors.diffDelBg
        case .hunk: CoveTheme.Colors.fill2
        case .context, .marker: .clear
        }
    }

    private func signColor(_ kind: TimelineDiffLine.Kind) -> Color {
        switch kind {
        case .added: CoveTheme.Colors.diffAdd
        case .removed: CoveTheme.Colors.diffDel
        case .hunk, .marker, .context: CoveTheme.Colors.text3
        }
    }

    private func textColor(_ kind: TimelineDiffLine.Kind) -> Color {
        switch kind {
        case .marker: CoveTheme.Colors.text3
        case .hunk: CoveTheme.Colors.text2
        case .context, .added, .removed: CoveTheme.Colors.text
        }
    }
}
