/// The in-place folder picker in Choose Environment. Only real directories have a page to import.
public struct ImportFolderBrowser: Sendable {
    public enum Location: Hashable, Sendable {
        case home
        case thisPC
        case directory(String)
    }

    public private(set) var location: Location = .home
    public private(set) var page: ImportFolderPage?
    public private(set) var rows: [DirectoryEntryItem] = []
    private var trail: [Location] = []
    private var home: String?
    private var drives: [DirectoryEntryItem] = []

    public init() {}

    public var path: String? {
        if case .directory(let path) = location { return path }
        return nil
    }

    public mutating func receive(_ page: ImportFolderPage, appending: Bool = false) {
        if location == .home && !appending {
            home = page.path
            drives = page.drives
        }
        self.page = page
        rows = appending ? rows + page.folders : page.folders
    }

    /// A typed path replaces the trail only when its page has loaded. Keep the initial drive list.
    public mutating func open(_ page: ImportFolderPage) {
        trail.removeAll()
        location = destination(page.path, platform: page.platform)
        self.page = page
        rows = page.folders
    }

    private func destination(_ path: String, platform: Device.Platform) -> Location {
        if let home, DevicePath.samePath(path, home, platform: platform) { return .home }
        return .directory(path)
    }

    public mutating func enter(_ folder: DirectoryEntryItem) {
        trail.append(location)
        show(.directory(folder.path))
    }

    private var atHomeOrRoot: Bool {
        // The initial home location survives a pending or failed reload.
        if location == .home { return true }
        guard let home, let page else { return false }
        return DevicePath.samePath(page.path, home, platform: page.platform)
            || DevicePath.parent(page.path, platform: page.platform) == nil
    }

    /// False at the original home boundary means return to the projects list.
    public mutating func goUp() -> Bool {
        if !drives.isEmpty && atHomeOrRoot {
            trail.removeAll()
            show(.thisPC)
            return true
        }
        if let previous = trail.popLast() {
            show(previous)
            return true
        }
        // A jump may have landed several levels down or entirely outside home.
        guard !atHomeOrRoot, let page, let parent = DevicePath.parent(page.path, platform: page.platform) else {
            return false
        }
        show(destination(parent, platform: page.platform))
        return true
    }

    private mutating func show(_ location: Location) {
        self.location = location
        page = nil
        rows = location == .thisPC ? drives : []
    }
}
