/// One gutter mark per run of changed lines. Several runs can open the same unified hunk.
public struct FileChanges: Sendable {
    public struct Mark: Hashable, Sendable {
        public enum Kind: Sendable { case added, modified, removed }
        public let kind: Kind
        public let lines: ClosedRange<Int>
        public let beforeFirst: Bool
        public let hunk: Int
    }

    public let diffs: [TimelineDiff]
    private let marks: [Mark]

    init(path: String = "", hunks: [FsGitDiffResult.Hunk] = []) {
        var diffs: [TimelineDiff] = []
        var marks: [Mark] = []
        for (index, hunk) in hunks.enumerated() {
            let diff = SessionProjector.unifiedDiff(
                id: String(index), path: path, rawLines: hunk.lines,
                oldStart: hunk.oldStart, newStart: hunk.newStart)
            diffs.append(diff)
            var next = hunk.newStart + (hunk.newLines == 0 ? 1 : 0)
            var removed = 0
            var added = 0
            func finish() {
                guard removed + added > 0 else { return }
                let first = max(1, added > 0 ? next : next - 1)
                let kind: Mark.Kind = added == 0 ? .removed : removed == 0 ? .added : .modified
                marks.append(
                    Mark(
                        kind: kind, lines: first...max(first, next + added - 1),
                        beforeFirst: added == 0 && next <= 1, hunk: index))
                next += added
                removed = 0
                added = 0
            }
            for line in diff.lines {
                switch line.kind {
                case .removed: removed += 1
                case .added: added += 1
                case .hunk, .marker: continue
                case .context:
                    finish()
                    next += 1
                }
            }
            finish()
        }
        self.diffs = diffs
        self.marks = marks
    }

    public func mark(at line: Int) -> Mark? {
        var low = 0
        var high = marks.count
        while low < high {
            let mid = (low + high) / 2
            let mark = marks[mid]
            if mark.lines.contains(line) { return mark }
            if line < mark.lines.lowerBound { high = mid } else { low = mid + 1 }
        }
        return nil
    }
}
