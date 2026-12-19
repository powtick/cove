import Foundation

/// The New Worktree form (components §11): a name, and a new branch named like it off a base, or a branch
/// to check out. The new branch follows the name until it is edited; nothing is prefixed.
public struct NewWorktreeForm: Hashable, Sendable {
    public enum Mode: Hashable, Sendable, CaseIterable {
        case newBranch
        case existingBranch
    }

    public enum Issue: Hashable, Sendable {
        case invalidName
        case taken(String)
        case invalidBranch
        case exists(String)
    }

    public var mode: Mode = .newBranch
    public private(set) var name: String
    public private(set) var newBranch: String
    /// The branch a new one starts from; nil starts from the repository's current branch.
    public var base: String?
    /// The branch to check out; nil until picked, then the first one not checked out is offered.
    public var existing: String?
    private var branchFollowsName = true

    public init(name: String, base: String?) {
        self.name = name
        self.newBranch = name
        self.base = base
    }

    /// The form a project opens with: a fresh name, based on the target's branch when the target is in this
    /// project, else on the main checkout's.
    public init(project: NewSessionProject, target: NewSessionTarget, name: String) {
        var base = project.mainCheckout?.branch
        if case .checkout(let projectID, let worktreeID) = target.place, projectID == project.id,
            let branch = project.checkout(id: worktreeID)?.branch
        {
            base = branch
        }
        self.init(name: name, base: base)
    }

    public mutating func setName(_ value: String) {
        name = value
        if branchFollowsName { newBranch = trimmedName }
    }

    public mutating func setNewBranch(_ value: String) {
        newBranch = value
        branchFollowsName = false
    }

    /// The branch to check out: the one picked, else the first local, then remote, one not checked out.
    public func existingBranch(in branches: [NewSessionBranch]) -> String? {
        existing ?? branches.first { $0.checkedOutIn == nil }?.name
    }

    // Keep the text as typed in each field. Preview, validation and submission use the same trimmed values.
    public var trimmedName: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var trimmedBranch: String { newBranch.trimmingCharacters(in: .whitespacesAndNewlines) }

    /// Report the first invalid field, or the target to select on Done. With no available branch both are nil.
    public func validation(
        in project: NewSessionProject,
        branches: [NewSessionBranch],
        platform: Device.Platform = .linux
    ) -> (issue: Issue?, fresh: FreshWorktree?) {
        let name = trimmedName
        guard WorktreeNameRules.isValid(name) else { return (.invalidName, nil) }
        if project.worktrees.contains(where: { DevicePath.sameName($0.name, name, platform: platform) }) {
            return (.taken(name), nil)
        }
        switch mode {
        case .newBranch:
            let branch = trimmedBranch
            guard WorktreeNameRules.isValidBranch(branch) else { return (.invalidBranch, nil) }
            if branches.contains(where: { !$0.isRemote && $0.name == branch }) { return (.exists(branch), nil) }
            return (nil, FreshWorktree(name: name, branch: .new(branch, base: base)))
        case .existingBranch:
            guard let picked = existingBranch(in: branches),
                branches.contains(where: { $0.name == picked && $0.checkedOutIn == nil })
            else { return (nil, nil) }
            return (nil, FreshWorktree(name: name, branch: .existing(picked)))
        }
    }
}

/// Worktree and branch names (api.md `WorktreeName`) and the readable two-word names the form offers.
enum WorktreeNameRules {
    private static let namePattern = try? NSRegularExpression(pattern: WorktreeNames.pattern)

    static func isValid(_ name: String) -> Bool {
        let range = NSRange(name.startIndex..., in: name)
        return namePattern?.firstMatch(in: name, range: range)?.range == range
    }

    /// A branch name git takes: `/`-separated parts of letters, digits, `_`, `.`, `-`; no `..`, no leading `-`.
    static func isValidBranch(_ name: String) -> Bool {
        let parts = name.split(separator: "/", omittingEmptySubsequences: false)
        let wellFormed = parts.allSatisfy { part in
            !part.isEmpty && part.unicodeScalars.allSatisfy { branchCharacters.contains($0) }
        }
        return wellFormed && !name.contains("..") && !name.hasPrefix("-")
    }

    /// Start at a random word pair, then visit each remaining pair at most once.
    static func freshName(taken: Set<String>, pickIndex: (Range<Int>) -> Int) -> String? {
        let first = WorktreeNames.first
        let second = WorktreeNames.second
        let count = first.count * second.count
        let start = pickIndex(0..<count)
        for offset in 0..<count {
            let index = (start + offset) % count
            let name = "\(first[index % first.count])-\(second[index / first.count])"
            if !taken.contains(name) { return name }
        }
        return nil
    }

    /// Names a new worktree should not get: the project's worktrees and its local branches.
    static func takenNames(in project: NewSessionProject, branches: [NewSessionBranch]) -> Set<String> {
        Set(project.worktrees.map(\.name) + branches.filter { !$0.isRemote }.map(\.name))
    }

    private static let branchCharacters = CharacterSet(
        charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_.-")
}
