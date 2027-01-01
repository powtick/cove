#if DEBUG
    import AgentBridgeKit
    import Foundation

    /// Replies for the offline topic fixture. Requests still go through the generated encoders and decoders.
    public enum TopicSample: String, Sendable {
        case edit, offline, noteFailure, starting, bytes, total, copyFailure, success

        @MainActor
        public func install(on client: DomainClient, domain: DomainModel, data: Data) async {
            await client.setSample { [weak domain] method, params in
                guard let domain else { throw CoveCallError.notConnected }
                return try await respond(to: method, params: params, domain: domain, data: data)
            }
        }

        private struct Snapshots: Decodable {
            let sessions: [String: SessionSnapshot]
            enum CodingKeys: String, CodingKey { case sessions = "abp_snapshots" }
        }

        @MainActor
        private func respond(to method: String, params: JSONValue, domain: DomainModel, data: Data) async throws
            -> JSONValue
        {
            switch method {
            case CoveOps.fsBrowse.name:
                let request = try params.decode(as: FsBrowseParams.self)
                let home = "/home/dev/code"
                var path = request.path ?? home
                if path == "~" || path.hasPrefix("~/") { path = home + path.dropFirst() }
                let folders: [FsBrowseResult.ItemResult]
                switch path {
                case home:
                    folders = [
                        .init(name: "docs", isRepo: false), .init(name: "ledger", isRepo: true),
                        .init(name: "projects", isRepo: false), .init(name: "tools", isRepo: false),
                    ]
                case home + "/projects":
                    folders = [.init(name: "archive", isRepo: false)]
                case home + "/docs", home + "/projects/archive", home + "/tools", home + "/ledger":
                    folders = []
                default:
                    throw CoveCallError.rpc(.init(code: -32004, message: "not_found", data: .init(name: "not_found")))
                }
                return try JSONValue(encoding: FsBrowseResult(items: folders, path: path))
            case CoveOps.repoAdd.name:
                let request = try params.decode(as: RepoAddParams.self)
                if request.create == true, request.path == "/home/dev/code/projects/archive" {
                    throw CoveCallError.rpc(
                        .init(code: -32004, message: "file_exists", data: .init(name: "file_exists")))
                }
                let workspace = CoveWorkspace(
                    id: request.create == true ? "created" : "docs", device: request.device, kind: .dir,
                    name: SessionPath.name(request.path), path: request.path, worktrees: [])
                return try JSONValue(encoding: RepoAddResult(workspace: workspace))
            case CoveOps.topicRepos.name:
                let request = try params.decode(as: TopicReposParams.self)
                guard self != .noteFailure, var topic = domain.topics[request.topic] else {
                    throw CoveCallError.rpc(.init(code: -32004, message: "conflict", data: .init(name: "conflict")))
                }
                let previous = topic.repos ?? []
                topic.repos = request.repos.compactMap { item in
                    if var row = previous.first(where: { $0.device == item.device && $0.workspace == item.workspace }) {
                        row.note = item.note
                        return row
                    }
                    guard let workspace = domain.workspaces[item.workspace], let device = domain.devices[item.device]
                    else { return nil }
                    return TopicRepo(
                        device: item.device, workspace: item.workspace, note: item.note,
                        deviceName: device.name, path: workspace.path, name: workspace.name, removed: false)
                }
                topic.version += 1
                return try JSONValue(encoding: TopicCreateResult(topic: topic))
            case CoveOps.sessionCreate.name, CoveOps.topicStart.name:
                // Only the reply arrives. Neither a list update nor a detail snapshot can supply the first bubble.
                guard self == .success,
                    var session = try JSONDecoder().decode(Snapshots.self, from: data).sessions[
                        "0190a8f0-0000-7000-8000-000000000204"]?.session
                else { throw CoveCallError.notConnected }
                session.id = "0190a8f0-0000-7000-8000-000000000299"
                if method == CoveOps.sessionCreate.name {
                    _ = try params.decode(as: SessionCreateParams.self)
                    return try JSONValue(encoding: SessionCreateResult(session: session))
                }
                let request = try params.decode(as: TopicStartParams.self)
                let topic = SessionTopic(
                    id: "started", name: request.topicName, mainSession: session.id, open: 1, waiting: 0, closed: 0,
                    version: 1, createdAt: "2026-12-20T01:00:00.000Z", updatedAt: "2026-12-20T01:00:00.000Z")
                return try JSONValue(encoding: TopicStartResult(session: session, topic: topic))
            case CoveOps.topicReplace.name:
                let request = try params.decode(as: TopicReplaceParams.self)
                if self == .copyFailure {
                    throw CoveCallError.rpc(
                        .init(
                            code: -32004, message: "source_changed",
                            data: .init(name: "topic_home_failed", reason: "source_changed")))
                }
                if self == .starting || self == .bytes || self == .total {
                    let progress = SessionLaunchProgress.creatingSession(
                        .init(
                            requestID: request.requestID,
                            copy: .init(
                                bytes: self == .starting ? 0 : 2_000_000, totalBytes: self == .total ? 5_000_000 : nil))
                    )
                    domain.apply(
                        .extensionNotification(
                            method: CoveNotifications.sessionLaunchProgress.name,
                            params: try JSONValue(encoding: progress)))
                    // Keep the single requested stage on screen until the fixture closes.
                    for await _ in AsyncStream<Void>(bufferingPolicy: .unbounded, { _ in }) {}
                    throw CancellationError()
                }
                guard self == .success, var topic = domain.topics[request.topic],
                    var row = domain.sessions[request.replaces], let device = domain.devices[request.device],
                    var session = try JSONDecoder().decode(Snapshots.self, from: data).sessions[request.replaces]?
                        .session
                else { throw CoveCallError.notConnected }
                session.id = "0190a8f0-0000-7000-8000-000000000299"
                row.summary.id = session.id
                row.summary.title = "Continue the export"
                row.summary.state.presence = .starting
                row.summary.state.since = Timestamp(domain.now())
                row.device = request.device
                domain.replaceSessions(Array(domain.sessions.values) + [row], cursor: nil)
                topic.mainSession = session.id
                topic.home?.device = request.device
                topic.home?.deviceName = device.name
                topic.version += 1
                return try JSONValue(encoding: TopicStartResult(session: session, topic: topic))
            default: throw CoveCallError.notConnected
            }
        }
    }
#endif
