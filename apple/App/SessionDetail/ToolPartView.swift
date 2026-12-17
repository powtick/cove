import CoveKit
import SwiftUI

/// Renders one detail block of a tool call (ANSI command output, unified diff, matches, todos, or text).
struct ToolPartView: View {
    let part: TimelineToolPart
    let isFullPage: Bool
    let onOpenFullTool: () -> Void
    let onOpenSession: (String) -> Void

    @Environment(\.colorScheme) private var colorScheme
    var loadDiff: ((TimelineDiff) async throws -> TimelineDiff)?
    @State private var fullDiff: TimelineDiff?
    @State private var showAll = false
    @State private var diffFailed = false
    /// components §6“Long content”: each block shows its first 20 lines.
    private static let previewLineLimit = 20

    var body: some View {
        switch part {
        case .command(_, let command, let exitCode, let durationMs, let lines, _, let isTruncated, _):
            let shown = isFullPage ? lines : Array(lines.prefix(Self.previewLineLimit))
            let needsMore = !isFullPage && (isTruncated || lines.count > Self.previewLineLimit)
            VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
                ScrollView(.horizontal, showsIndicators: false) {
                    VStack(alignment: .leading, spacing: 0) {
                        if !command.isEmpty {
                            Text("$ \(command)")
                                .font(CoveTheme.Typography.codeBold)
                                .foregroundStyle(CoveTheme.Colors.text)
                        }
                        ForEach(Array(shown.enumerated()), id: \.offset) { _, line in
                            TerminalPalette.line(line, scheme: colorScheme)
                        }
                    }
                    .textSelection(.enabled)
                    .padding(.horizontal, CoveTheme.Space.codeX)
                    .padding(.vertical, CoveTheme.Space.s1)
                }
                .background(CoveTheme.Colors.term, in: RoundedRectangle(cornerRadius: CoveTheme.Radius.row))
                .overlay {
                    RoundedRectangle(cornerRadius: CoveTheme.Radius.row)
                        .strokeBorder(CoveTheme.Colors.hair, lineWidth: CoveTheme.Size.hairline)
                }

                if exitCode != nil || durationMs != nil {
                    // components §6: “Exit code 1 · 0.4s”.
                    HStack(spacing: CoveTheme.Space.tight) {
                        if let code = exitCode {
                            Text(String(localized: "Exit code \(code)"))
                                .foregroundStyle(CoveTheme.Colors.text3)
                        }
                        if exitCode != nil && durationMs != nil {
                            Text(verbatim: "·").foregroundStyle(CoveTheme.Colors.text3)
                        }
                        if let ms = durationMs {
                            Text(CoveCopy.toolDuration(ms: ms))
                                .foregroundStyle(CoveTheme.Colors.text3)
                        }
                    }
                    .font(CoveTheme.Typography.footnote)
                    .monospacedDigit()
                }

                if needsMore {
                    moreButton(title: String(localized: "Show all \(lines.count) lines"), action: onOpenFullTool)
                }
            }

        case .diff(let diff):
            let file = fullDiff ?? diff
            let fetching = file.canFetch && loadDiff != nil
            VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
                UnifiedDiffView(
                    diff: file, maxLines: isFullPage || showAll ? nil : Self.previewLineLimit, fetching: fetching)
                if fetching {
                    if diffFailed {
                        moreButton(title: String(localized: "Retry")) { diffFailed = false }
                    } else {
                        LoadingBarsView()
                    }
                } else if !isFullPage && !showAll && file.lines.count > Self.previewLineLimit {
                    moreButton(title: String(localized: "Show all \(file.lines.count) lines")) {
                        showAll = true
                    }
                }
            }
            .task(id: fetching && !diffFailed) {
                guard fetching, !diffFailed, let loadDiff else { return }
                do {
                    let loaded = try await loadDiff(diff)
                    try Task.checkCancellation()
                    fullDiff = loaded
                } catch {
                    if !Task.isCancelled { diffFailed = true }
                }
            }

        case .matches(_, let items):
            if items.isEmpty {
                Text("No results")
                    .font(CoveTheme.Typography.footnote)
                    .foregroundStyle(CoveTheme.Colors.text3)
            } else {
                VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
                    ForEach(isFullPage ? items : Array(items.prefix(Self.previewLineLimit))) { item in
                        VStack(alignment: .leading, spacing: 0) {
                            if let path = item.path {
                                Text(item.line.map { "\(path):\($0)" } ?? path)
                                    .font(CoveTheme.Typography.codeBold)
                                    .foregroundStyle(CoveTheme.Colors.text2)
                            } else if let title = item.title {
                                Text(title)
                                    .font(CoveTheme.Typography.footnoteMedium)
                                    .foregroundStyle(CoveTheme.Colors.text2)
                            }
                            if let preview = item.preview, !preview.isEmpty {
                                Text(preview)
                                    .font(CoveTheme.Typography.code)
                                    .foregroundStyle(CoveTheme.Colors.text)
                                    .lineLimit(isFullPage ? nil : 2)
                            }
                        }
                    }
                    if !isFullPage && items.count > Self.previewLineLimit {
                        moreButton(title: String(localized: "Show all \(items.count) lines"), action: onOpenFullTool)
                    }
                }
                .padding(.horizontal, CoveTheme.Space.codeX)
                .padding(.vertical, CoveTheme.Space.s1)
                .background(CoveTheme.Colors.fill, in: RoundedRectangle(cornerRadius: CoveTheme.Radius.row))
            }

        case .todo(_, let entries):
            if entries.isEmpty {
                Text("Cleared steps")
                    .font(CoveTheme.Typography.footnote)
                    .foregroundStyle(CoveTheme.Colors.text3)
            } else {
                VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
                    ForEach(entries) { entry in
                        HStack(alignment: .firstTextBaseline, spacing: CoveTheme.Space.s1) {
                            Image(systemName: todoIcon(entry.status))
                                .font(CoveTheme.Typography.footnote)
                                .foregroundStyle(todoColor(entry.status))
                            Text(entry.text)
                                .font(
                                    entry.status == .inProgress
                                        ? CoveTheme.Typography.subheadlineMedium : CoveTheme.Typography.subheadline
                                )
                                .foregroundStyle(todoTextColor(entry.status))
                            Spacer(minLength: CoveTheme.Space.tight)
                            Text(todoStatusLabel(entry.status))
                                .font(CoveTheme.Typography.footnote)
                                .foregroundStyle(
                                    entry.status == .failed ? CoveTheme.Colors.err : CoveTheme.Colors.text3)
                        }
                    }
                }
            }

        case .text(_, let lines, _, let isTruncated, _):
            let shown = isFullPage ? lines : Array(lines.prefix(Self.previewLineLimit))
            VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
                ScrollView(.horizontal, showsIndicators: false) {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(Array(shown.enumerated()), id: \.offset) { _, line in
                            TerminalPalette.line(line, scheme: colorScheme)
                        }
                    }
                    .textSelection(.enabled)
                    .padding(.horizontal, CoveTheme.Space.codeX)
                    .padding(.vertical, CoveTheme.Space.s1)
                }
                .background(CoveTheme.Colors.fill, in: RoundedRectangle(cornerRadius: CoveTheme.Radius.row))

                if !isFullPage && (isTruncated || lines.count > Self.previewLineLimit) {
                    moreButton(title: String(localized: "Show all \(lines.count) lines"), action: onOpenFullTool)
                }
            }

        case .sessionLink(_, let sessionID, let title):
            Button {
                onOpenSession(sessionID)
            } label: {
                HStack(spacing: CoveTheme.Space.tight) {
                    Image(systemName: "arrow.up.right.square")
                        .font(CoveTheme.Typography.footnote)
                    Text(title ?? sessionID)
                        .font(CoveTheme.Typography.footnoteMedium)
                }
                .foregroundStyle(CoveTheme.Colors.text2)
            }
            .buttonStyle(.cove)

        case .error(_, let message):
            Text(message)
                .font(CoveTheme.Typography.code)
                .foregroundStyle(CoveTheme.Colors.err)
                .padding(.horizontal, CoveTheme.Space.codeX)
                .padding(.vertical, CoveTheme.Space.s1)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func moreButton(title: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: CoveTheme.Space.tight) {
                Text(title)
                    .font(CoveTheme.Typography.footnoteMedium)
                Image(systemName: "chevron.right")
                    .font(CoveTheme.Typography.footnote)
            }
            .foregroundStyle(CoveTheme.Colors.text2)
            .frame(minWidth: CoveTheme.Size.hit, minHeight: CoveTheme.Size.hit)
            .contentShape(Rectangle())
        }
        .buttonStyle(.cove)
    }
}

func todoIcon(_ status: TimelineTodoEntry.Status) -> String {
    switch status {
    case .completed: "checkmark.circle.fill"
    case .inProgress: "circle.inset.filled"
    case .failed: "xmark.circle"
    case .skipped, .cancelled: "minus.circle"
    case .pending: "circle"
    }
}

func todoColor(_ status: TimelineTodoEntry.Status) -> Color {
    switch status {
    case .completed: CoveTheme.Colors.ok
    case .inProgress: CoveTheme.Colors.text
    case .failed: CoveTheme.Colors.err
    case .skipped, .cancelled, .pending: CoveTheme.Colors.text3
    }
}

func todoTextColor(_ status: TimelineTodoEntry.Status) -> Color {
    switch status {
    case .inProgress: CoveTheme.Colors.text
    case .failed: CoveTheme.Colors.err
    case .completed: CoveTheme.Colors.text2
    case .skipped, .cancelled, .pending: CoveTheme.Colors.text3
    }
}

func todoStatusLabel(_ status: TimelineTodoEntry.Status) -> String {
    switch status {
    case .completed: String(localized: "Completed")
    case .inProgress: String(localized: "In progress")
    case .failed: String(localized: "Failed")
    case .skipped: String(localized: "Skipped")
    case .cancelled: String(localized: "Cancelled")
    case .pending: String(localized: "Pending")
    }
}
