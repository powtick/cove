import AgentBridgeKit
import Foundation

/// The bridge exposes a single value per content index: patch, then new text, then old text.
struct ToolEdit: Hashable, Sendable {
    let field: String
    var block: ToolContent.Diff
    var hitLimit = false

    var value: Bounded? { block.patch ?? block.newText ?? block.oldText }
    var readable: Bool { value?.truncated == .bridge }
    var partial: Bool {
        if hitLimit { return true }
        if let patch = block.patch { return patch.truncated != nil }
        return block.newText?.truncated != nil || block.oldText?.truncated != nil
    }

    mutating func replaceValue(with content: LoadedItemContent) {
        hitLimit = content.isTruncated
        let loaded = Bounded(text: content.text, bytes: content.totalBytes)
        if block.patch != nil {
            block.patch = loaded
        } else if block.newText != nil {
            block.newText = loaded
        } else {
            block.oldText = loaded
        }
    }

    func rows() -> [String] {
        func lines(_ value: Bounded?, fetching: Bool) -> [String] {
            guard var text = value?.text, !text.isEmpty else { return [] }
            if fetching, let cut = text.range(of: "\n…\n") { text = String(text[..<cut.lowerBound]) }
            text = text.replacingOccurrences(of: "\r\n", with: "\n")
            if text.hasSuffix("\n") { text.removeLast() }
            return text.components(separatedBy: "\n")
        }

        let added = block.change.normalized == .add
        if let patch = block.patch, !patch.text.isEmpty {
            let patchLines = lines(patch, fetching: readable)
            let body = patchLines[(patchLines.firstIndex { $0.hasPrefix("@@") } ?? 0)...]
            if added { return body.filter { $0.hasPrefix("+") }.map { " \($0.dropFirst())" } }
            return Array(body)
        }
        let old = lines(block.oldText, fetching: readable && block.newText == nil).map { "-\($0)" }
        let new = lines(block.newText, fetching: readable).map { (added ? " " : "+") + $0 }
        return old + new
    }
}

extension SessionProjector {
    internal static func projectToolCall(
        item: Item,
        call: ItemBody.ToolCall,
        waiting: Bool,
        streamed: StreamedText?,
        sessionTitles: [String: String]
    ) -> TimelineToolCall {
        var parts: [TimelineToolPart] = []
        var totalAdd = 0
        var totalDel = 0

        let contents = call.content ?? []
        let edits = contents.enumerated().compactMap { index, content -> ToolEdit? in
            guard case .diff(let block) = content else { return nil }
            return ToolEdit(field: "content.\(index)", block: block)
        }
        var files = Dictionary(grouping: edits, by: { $0.block.path.path })
        for (index, content) in contents.enumerated() {
            let partID = "\(item.id)-p-\(index)"
            let field = "content.\(index)"
            switch content {
            case .command(let cmd):
                let baseOut = cmd.output?.text ?? ""
                let rawOut =
                    (streamed?.field == .output && call.status == .running)
                    ? (baseOut + (streamed?.text ?? "")) : baseOut
                let lines = rawOut.isEmpty ? [] : rawOut.components(separatedBy: "\n")
                parts.append(
                    .command(
                        id: partID,
                        command: cmd.command,
                        exitCode: cmd.exitCode,
                        durationMs: call.durationMs,
                        lines: lines,
                        totalBytes: cmd.output?.bytes,
                        isTruncated: cmd.output?.truncated != nil,
                        contentField: cmd.output?.truncated == .bridge ? field : ""
                    )
                )

            case .diff(let diff):
                guard let edits = files.removeValue(forKey: diff.path.path) else { continue }
                let parsed = parseDiff(id: "\(partID)-\(item.rev)", edits: edits)
                totalAdd += parsed.addedCount
                totalDel += parsed.removedCount
                parts.append(.diff(parsed))

            case .matches(let items):
                let entries = items.enumerated().map { idx, match in
                    TimelineMatchEntry(
                        id: "\(partID)-m-\(idx)",
                        path: match.path?.path,
                        line: match.line,
                        title: match.title,
                        preview: match.preview
                    )
                }
                parts.append(.matches(id: partID, items: entries))

            case .todo(let entries):
                let projected = entries.enumerated().map { idx, entry in
                    TimelineTodoEntry(
                        id: entry.id ?? "\(partID)-todo-\(idx)",
                        text: entry.text,
                        status: mapTodoStatus(entry.status),
                        activeText: entry.activeText
                    )
                }
                parts.append(.todo(id: partID, entries: projected))

            case .text(let bounded):
                let lines = bounded.text.isEmpty ? [] : bounded.text.components(separatedBy: "\n")
                parts.append(
                    .text(
                        id: partID,
                        lines: lines,
                        totalBytes: bounded.bytes,
                        isTruncated: bounded.truncated != nil,
                        contentField: bounded.truncated == .bridge ? field : ""
                    )
                )

            case .session(let childID):
                parts.append(.sessionLink(id: partID, sessionID: childID, title: sessionTitles[childID]))

            case .image, .unknown:
                break
            }
        }

        let hasCommandPart = parts.contains {
            if case .command = $0 { return true }
            return false
        }
        if let output = call.output, !output.text.isEmpty {
            let text =
                (streamed?.field == .output && !hasCommandPart) ? (output.text + (streamed?.text ?? "")) : output.text
            parts.append(
                .text(
                    id: "\(item.id)-output",
                    lines: text.components(separatedBy: "\n"),
                    totalBytes: output.bytes,
                    isTruncated: output.truncated != nil,
                    contentField: output.truncated == .bridge ? "output" : ""
                )
            )
        } else if !hasCommandPart, streamed?.field == .output, let liveOutput = streamed?.text, !liveOutput.isEmpty {
            parts.append(
                .text(
                    id: "\(item.id)-output",
                    lines: liveOutput.components(separatedBy: "\n"),
                    totalBytes: nil,
                    isTruncated: false,
                    contentField: ""
                )
            )
        }

        if let error = call.error, !error.isEmpty {
            parts.append(.error(id: "\(item.id)-error", message: error))
        }

        let partial = edits.contains(where: \.partial)
        return TimelineToolCall(
            id: item.id,
            callID: call.callID,
            kind: mapToolKind(call.kind),
            title: call.title,
            status: mapToolStatus(call.status),
            startedAtISO: (call.startedAt ?? item.createdAt).rawValue,
            durationMs: call.durationMs,
            addedCount: partial ? 0 : totalAdd,
            removedCount: partial ? 0 : totalDel,
            parts: parts, waitingForAnswer: waiting,
            location: fileLocation(call),
            mcp: call.mcp.map { MCPToolReference(server: $0.server, tool: $0.tool) }
        )
    }

    /// A read's or a write's file, unless its diff already names it (the diff's own header links it then).
    static func fileLocation(_ call: ItemBody.ToolCall) -> TimelineFileLocation? {
        guard [.read, .edit, .write].contains(mapToolKind(call.kind)), let first = call.locations?.first,
            !first.path.path.isEmpty
        else { return nil }
        let diffed = (call.content ?? []).contains { content in
            if case .diff(let diff) = content { return diff.path.path == first.path.path }
            return false
        }
        return diffed ? nil : TimelineFileLocation(path: first.path.path, line: first.line)
    }

    static func parseDiff(id: String, edits: [ToolEdit]) -> TimelineDiff {
        let first = edits[0].block
        return unifiedDiff(
            id: id, path: first.path.path, oldPath: first.oldPath?.path, kind: first.change.normalized.rawValue,
            rawLines: edits.flatMap { $0.rows() }, truncated: edits.contains(where: \.partial),
            pending: edits.contains(where: \.readable) ? edits : [])
    }

    /// File previews and tool output share the same numbered comparison rows.
    static func unifiedDiff(
        id: String, path: String, oldPath: String? = nil, kind: String = "modify", rawLines: [String],
        oldStart: Int? = nil, newStart: Int? = nil, truncated: Bool = false, pending: [ToolEdit] = []
    ) -> TimelineDiff {
        var beforeLine = oldStart ?? 1
        var afterLine = newStart ?? 1
        var added = 0
        var removed = 0
        var lines: [TimelineDiffLine] = []
        lines.reserveCapacity(rawLines.count)

        for (index, raw) in rawLines.enumerated() {
            if raw.hasPrefix("\\ No newline") {
                lines.append(TimelineDiffLine(id: index, kind: .marker, lineNumber: "", sign: "", text: raw))
            } else if raw.hasPrefix("@@") {
                if let parsed = parseHunkNumbers(raw) {
                    beforeLine = parsed.oldStart
                    afterLine = parsed.newStart
                }
                lines.append(TimelineDiffLine(id: index, kind: .hunk, lineNumber: "", sign: "", text: raw))
            } else if raw.hasPrefix("+") {
                added += 1
                lines.append(
                    TimelineDiffLine(
                        id: index,
                        kind: .added,
                        lineNumber: "\(afterLine)",
                        sign: "+",
                        text: String(raw.dropFirst())
                    )
                )
                afterLine += 1
            } else if raw.hasPrefix("-") {
                removed += 1
                lines.append(
                    TimelineDiffLine(
                        id: index,
                        kind: .removed,
                        lineNumber: "\(beforeLine)",
                        sign: "-",
                        text: String(raw.dropFirst())
                    )
                )
                beforeLine += 1
            } else {
                let text = raw.hasPrefix(" ") ? String(raw.dropFirst()) : raw
                lines.append(
                    TimelineDiffLine(
                        id: index,
                        kind: .context,
                        lineNumber: "\(afterLine)",
                        sign: " ",
                        text: text
                    )
                )
                beforeLine += 1
                afterLine += 1
            }
        }

        return TimelineDiff(
            id: id,
            path: path,
            oldPath: oldPath,
            changeKind: kind,
            addedCount: kind == "add" ? lines.count : added,
            removedCount: removed,
            lines: lines,
            isTruncated: truncated,
            pending: pending
        )
    }

    private static func parseHunkNumbers(_ header: String) -> (oldStart: Int, newStart: Int)? {
        let parts = header.split(separator: " ")
        guard parts.count >= 3,
            parts[1].hasPrefix("-"),
            parts[2].hasPrefix("+")
        else {
            return nil
        }
        let oldStr = parts[1].dropFirst().split(separator: ",").first ?? ""
        let newStr = parts[2].dropFirst().split(separator: ",").first ?? ""
        guard let oldStart = Int(oldStr), let newStart = Int(newStr) else { return nil }
        return (oldStart, newStart)
    }

    /// A call is described by structured input, never by parsing a localized title.
    static func currentActivity(_ items: [Item], waiting: Set<String>, interactions: [String: Interaction])
        -> TurnActivity?
    {
        for item in items.reversed() where item.hidden != true && !waiting.contains(item.id) {
            switch item.body {
            case .reasoning where !item.final:
                return TurnActivity(id: item.id, kind: .think, object: nil, since: item.createdAt.rawValue)
            case .toolCall(let call) where call.status == .running:
                if call.interaction.flatMap({ interactions[$0] })?.state.isOpen == true { continue }
                let kind = mapToolKind(call.kind)
                return TurnActivity(
                    id: item.id, kind: kind, object: activityObject(call, kind: kind),
                    since: (call.startedAt ?? item.createdAt).rawValue)
            default: continue
            }
        }
        // Only the agent's own echo starts this step. A local bubble or queued input cannot.
        if let last = items.last(where: { $0.hidden != true }), case .userMessage = last.body {
            return TurnActivity(id: last.id, kind: .think, object: nil, since: last.createdAt.rawValue)
        }
        return nil
    }

    private static func activityObject(_ call: ItemBody.ToolCall, kind: TimelineToolCall.Kind) -> String? {
        func field(_ keys: String...) -> String? {
            guard case .object(let values) = call.input else { return nil }
            for key in keys {
                if case .string(let text) = values[key], !text.isEmpty { return text }
            }
            return nil
        }
        let object: String?
        switch kind {
        case .execute:
            object =
                call.content?.compactMap { part -> String? in
                    if case .command(let command) = part { return command.command }
                    return nil
                }.first ?? field("command", "cmd")
        case .read, .edit, .write:
            let path = call.locations?.first?.path.path ?? field("file_path", "path", "filePath", "file")
            object = path?.split(whereSeparator: { $0 == "/" || $0 == "\\" }).last.map(String.init)
        case .search, .webSearch: object = field("query", "pattern", "q")
        case .fetch: object = field("url")
        case .task: object = field("description")
        default: object = nil
        }
        return object?.split(whereSeparator: \.isNewline).first.map(String.init)
    }

    internal static func mapTodoStatus(_ status: TodoEntry.Status) -> TimelineTodoEntry.Status {
        switch status.normalized {
        case .inProgress: return .inProgress
        case .completed: return .completed
        case .failed: return .failed
        case .skipped: return .skipped
        case .cancelled: return .cancelled
        default: return .pending
        }
    }

    private static func mapToolKind(_ kind: ToolKind) -> TimelineToolCall.Kind {
        switch kind.normalized {
        case .read: return .read
        case .edit, .delete, .move: return .edit
        case .execute: return .execute
        case .search: return .search
        case .webSearch: return .webSearch
        case .think: return .think
        case .fetch: return .fetch
        case .task: return .task
        case .todo: return .todo
        default: return .other
        }
    }

    private static func mapToolStatus(_ status: ToolStatus) -> TimelineToolCall.Status {
        switch status {
        case .pending: return .pending
        case .running: return .running
        case .completed: return .completed
        case .failed, .denied: return .failed
        case .cancelled: return .cancelled
        default: return .completed
        }
    }
}
