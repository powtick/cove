import Foundation

/// A device row's hardware mark (design/tokens/marks.js `HARDWARE_MARKS`).
public enum Hardware: String, Sendable {
    case laptop, mini, studio, server, desktop

    /// From the reported model, else the words in the name, else the platform: Linux is a server.
    public init(name: String, platform: String, model: String?) {
        if platform == "linux" {
            self = .server
            return
        }
        let words = "\(model ?? "") \(name)".lowercased().filter { $0.isLetter || $0.isNumber }
        if words.contains("macbook") || ["laptop", "notebook", "thinkpad"].contains(where: words.contains) {
            self = .laptop
        } else if words.contains("macmini") {
            self = .mini
        } else if words.contains("macstudio") {
            self = .studio
        } else {
            self = .desktop
        }
    }
}

/// What the list knows about one joined domain, read from its model.
public struct NavigationSource: Sendable {
    public struct DeviceInfo: Sendable {
        public let id: String
        public let name: String
        public let hardware: Hardware
        public let online: Bool
        public init(id: String, name: String, hardware: Hardware, online: Bool) {
            self.id = id
            self.name = name
            self.hardware = hardware
            self.online = online
        }
    }

    /// A project in the hub's order: its primary checkout's id, branch and path, and its folder.
    public struct ProjectInfo: Sendable {
        public let header: RepositoryGroup
        public let primaryWorktreeID: String?
        public let primaryBranch: String?
        public let path: String
        public let worktreePaths: [String: String]
        public init(
            header: RepositoryGroup, primaryWorktreeID: String?, primaryBranch: String?, path: String,
            worktreePaths: [String: String]
        ) {
            self.header = header
            self.primaryWorktreeID = primaryWorktreeID
            self.primaryBranch = primaryBranch
            self.path = path
            self.worktreePaths = worktreePaths
        }
    }

    public let id: String
    public let name: String
    public let devices: [DeviceInfo]
    public let projects: [ProjectInfo]
    /// Its topics, the oldest first.
    public let topics: [TopicEntry]

    public init(
        id: String, name: String, devices: [DeviceInfo], projects: [ProjectInfo], topics: [TopicEntry] = []
    ) {
        self.id = id
        self.name = name
        self.devices = devices
        self.projects = projects
        self.topics = topics
    }
}
