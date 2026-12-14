import AgentBridgeKit
import CoveKit
import Foundation
import Observation
import Testing

/// Immutable stream continuation + actor-isolated mock hub; safe across Sendable boundaries.
private final class M1MockConnection: WebSocketConnection, @unchecked Sendable {
    let events: AsyncStream<TransportEvent>
    private let continuation: AsyncStream<TransportEvent>.Continuation
    private let server: M1MockHubServer

    init(server: M1MockHubServer) {
        let (stream, cont) = AsyncStream.makeStream(of: TransportEvent.self)
        self.events = stream
        self.continuation = cont
        self.server = server
        cont.yield(.opened)
    }

    func send(_ data: Data) async throws {
        let replies = await server.handle(data)
        for frame in replies {
            continuation.yield(.binary(frame))
        }
    }

    func close(code: Int, reason: String?) async {
        await server.markDisconnected()
        continuation.yield(.closed(.normal))
        continuation.finish()
    }
}

private actor M1MockHubServer {
    var domain: Domain
    var devices: [Device]
    var workspaces: [CoveWorkspace]
    let fixture: MockHubFixture

    var resourceWatchLiveHistory: [Bool?] = []
    var revokedClientIDs: [String] = []
    var backupRunCount = 0
    var requestGetCount = 0
    var returnUnknownOnBackup = false
    var failNotifyPrefsSet = false
    var failBrowseWithPathDenied = false
    var disconnectedCount = 0
    var notifyPrefs = NotifyPrefs(pending: true, done: true, error: true, sound: true)

    private var decoder = FrameDecoder()

    init(fixture: MockHubFixture) {
        self.fixture = fixture
        self.domain = fixture.domain
        self.devices = fixture.devices
        self.workspaces = fixture.workspaces
    }

    func markDisconnected() {
        disconnectedCount += 1
    }

    func setBackupUnknown(_ flag: Bool) {
        returnUnknownOnBackup = flag
    }

    func setFailNotifyPrefs(_ flag: Bool) {
        failNotifyPrefsSet = flag
    }

    func setFailBrowsePathDenied(_ flag: Bool) {
        failBrowseWithPathDenied = flag
    }

    func handle(_ bytes: Data) -> [Data] {
        let (frames, _) = decoder.push(bytes)
        var out: [Data] = []
        for frame in frames where frame.kind == .rpc {
            guard let packet = try? RPCPacket(parsing: frame.payload),
                case .single(.request(let id, let method, let params)) = packet
            else { continue }
            out.append(contentsOf: respond(id: id, method: method, params: params ?? .object([:])))
        }
        return out
    }

    private func ok<T: Encodable>(_ id: RequestID, _ value: T) -> Data {
        (try? WireFrameCodec.rpcSuccess(id: id, encodable: value))
            ?? Frame(kind: .rpc, payload: RPCMessage.response(id: id, outcome: .success(.object([:]))).encoded).encoded
    }

    private func err(_ id: RequestID, code: Int = -32004, name: String, message: String, extra: JSONObject = [:])
        -> Data
    {
        var data = extra
        data["name"] = .string(name)
        let rpcErr = RPCError(code: code, message: message, data: .object(data))
        return Frame(kind: .rpc, payload: RPCMessage.response(id: id, outcome: .failure(rpcErr)).encoded).encoded
    }

    private func respond(id: RequestID, method: String, params: JSONValue) -> [Data] {
        let cursor = Cursor(epoch: 1, seq: 1)
        switch method {
        case "initialize":
            let initRes = InitializeResult(
                protocolVersion: AgentBridgeKit.protocolVersion,
                server: ServerInfo(name: "mock", version: "0.1.0"),
                capabilities: Capabilities(),
                connection: InitializeResult.Connection(id: "conn-m1"),
                limits: Limits(
                    maxFramePayload: 16 * 1024 * 1024,
                    maxInputBytes: 256 * 1024,
                    pingIntervalMs: 25_000,
                    pingTimeoutMs: 60_000,
                    maxExtBytes: 16 * 1024
                )
            )
            return [ok(id, initRes)]

        case CoveOps.hello.name:
            return [ok(id, fixture.hello)]

        case "hosts/list":
            return [ok(id, HostsListResult(hosts: fixture.hosts))]

        case CoveOps.domainGet.name:
            return [ok(id, DomainGetResult(domain: domain, cursor: cursor))]

        case CoveOps.deviceList.name:
            return [ok(id, DeviceListResult(items: devices, cursor: cursor))]

        case CoveOps.worktreeList.name:
            return [ok(id, WorktreeListResult(items: workspaces, cursor: cursor))]

        case CoveOps.sessionList.name:
            let archivedOnly = params["archived"]?.boolValue ?? false
            let filtered = fixture.sessions.filter { ($0.archivedAt != nil) == archivedOnly }
            return [ok(id, SessionListResult(items: filtered, cursor: cursor))]

        case CoveOps.providerList.name:
            return [ok(id, ProviderListResult(items: fixture.providers, cursor: cursor))]

        case CoveOps.taskList.name:
            return [ok(id, TaskListResult(items: fixture.tasks, cursor: cursor))]

        case CoveOps.watch.name:
            if case .array(let subs) = params["subscriptions"] {
                for item in subs where item["topic"]?.stringValue == "device_resources" {
                    resourceWatchLiveHistory.append(item["live"]?.boolValue)
                }
            }
            return [ok(id, WatchResult(subscriptions: []))]

        case CoveOps.deviceRename.name:
            guard let devID = params["device"]?.stringValue,
                let newName = params["name"]?.stringValue,
                let version = params["version"]?.intValue,
                let idx = devices.firstIndex(where: { $0.id == devID })
            else {
                return [err(id, code: -32002, name: CoveErrorName.notFound.rawValue, message: "Not found")]
            }
            guard devices[idx].version == version else {
                return [err(id, code: -32010, name: CoveErrorName.conflict.rawValue, message: "Version conflict")]
            }
            devices[idx].name = newName
            devices[idx].version += 1
            return [ok(id, DeviceRenameResult(device: devices[idx]))]

        case CoveOps.domainRename.name:
            guard let newName = params["name"]?.stringValue else {
                return [err(id, code: -32602, name: CoveErrorName.invalidParams.rawValue, message: "Missing name")]
            }
            domain.name = newName
            return [ok(id, DomainRenameResult(domain: domain))]

        case CoveOps.domainUpdateSettings.name:
            let key = params["key"]?.stringValue
            let version = params["version"]?.intValue
            if key == "backup" {
                guard version == domain.settings.backup.version,
                    let value = try? params["value"]?.decode(as: BackupSettings.self)
                else {
                    return [err(id, code: -32010, name: CoveErrorName.conflict.rawValue, message: "Conflict")]
                }
                domain.settings.backup.value = value
                domain.settings.backup.version += 1
                return [ok(id, DomainUpdateSettingsResult(domain: domain))]
            }
            if key == "connection" {
                guard version == domain.settings.connection.version,
                    let value = try? params["value"]?.decode(as: ConnectionSettings.self)
                else {
                    return [err(id, code: -32010, name: CoveErrorName.conflict.rawValue, message: "Conflict")]
                }
                domain.settings.connection.value = value
                domain.settings.connection.version += 1
                return [ok(id, DomainUpdateSettingsResult(domain: domain))]
            }
            return [err(id, code: -32602, name: CoveErrorName.invalidParams.rawValue, message: "Bad key")]

        case CoveOps.backupRun.name:
            backupRunCount += 1
            if returnUnknownOnBackup {
                let reqID = params["request_id"]?.stringValue ?? "req-backup-unknown"
                return [
                    err(
                        id,
                        code: -32009,
                        name: CoveErrorName.resultUnknown.rawValue,
                        message: "Connection lost before confirmation",
                        extra: ["request_id": .string(reqID), "retryable": .bool(false)]
                    )
                ]
            }
            domain.backup = Domain.Backup(
                running: false,
                last: Domain.Backup.Last(
                    at: Timestamp(rawValue: "2026-12-07T07:00:00.000Z"),
                    ok: true,
                    sizeBytes: 12_345_678
                )
            )
            return [ok(id, BackupRunResult(domain: domain))]

        case CoveOps.requestGet.name:
            requestGetCount += 1
            domain.backup = Domain.Backup(
                running: false,
                last: Domain.Backup.Last(
                    at: Timestamp(rawValue: "2026-12-07T07:05:00.000Z"),
                    ok: true,
                    sizeBytes: 18_400_000
                )
            )
            return [ok(id, RequestGetResult(state: .done, op: CoveOps.backupRun.name))]

        case CoveOps.clientRevoke.name:
            if let clientID = params["client"]?.stringValue {
                revokedClientIDs.append(clientID)
                for idx in devices.indices {
                    devices[idx].clients.removeAll { $0.id == clientID }
                }
            }
            return [ok(id, Empty())]

        case CoveOps.clientNotifyPrefs.name:
            return [ok(id, ClientNotifyPrefsResult(prefs: notifyPrefs))]

        case CoveOps.clientSetNotifyPrefs.name:
            if failNotifyPrefsSet {
                return [err(id, code: -32009, name: CoveErrorName.dbBusy.rawValue, message: "Database busy")]
            }
            if let next = try? params["prefs"]?.decode(as: NotifyPrefs.self) {
                notifyPrefs = next
            }
            return [ok(id, ClientSetNotifyPrefsResult(prefs: notifyPrefs))]

        case CoveOps.fsBrowse.name:
            if failBrowseWithPathDenied {
                return [err(id, code: -32008, name: CoveErrorName.pathDenied.rawValue, message: "Path denied")]
            }
            let reqPath = params["path"]?.stringValue ?? "/Users/alex"
            let after = params["after"]?.stringValue
            if after == nil {
                return [
                    ok(
                        id,
                        FsBrowseResult(
                            items: [FsBrowseResult.ItemResult(name: "cove-app", isRepo: true, workspace: "ws-app")],
                            next: "page-2",
                            path: reqPath
                        )
                    )
                ]
            }
            return [
                ok(
                    id,
                    FsBrowseResult(
                        items: [FsBrowseResult.ItemResult(name: "notes", isRepo: false)],
                        next: nil,
                        path: reqPath
                    )
                )
            ]

        case CoveOps.repoAdd.name:
            let devID = params["device"]?.stringValue ?? ""
            let path = params["path"]?.stringValue ?? ""
            let ws = CoveWorkspace(
                id: "ws-added-1",
                device: devID,
                position: workspaces.filter { $0.device == devID }.count,
                kind: .git,
                name: URL(fileURLWithPath: path).lastPathComponent,
                path: path,
                repo: CoveWorkspace.Repo(name: URL(fileURLWithPath: path).lastPathComponent),
                worktrees: [
                    Worktree(
                        id: "wt-added-main",
                        name: URL(fileURLWithPath: path).lastPathComponent,
                        path: path,
                        branch: "main",
                        main: true,
                        liveSessions: 0
                    )
                ]
            )
            workspaces.append(ws)
            return [ok(id, RepoAddResult(workspace: ws))]

        default:
            return [ok(id, Empty())]
        }
    }
}

private struct M1MockTransport: WebSocketTransport {
    let server: M1MockHubServer
    func connect(
        url: URL,
        bearerToken: String,
        pinnedFingerprint: Fingerprint
    ) async throws -> any WebSocketConnection {
        M1MockConnection(server: server)
    }
}

@Suite("M1 Devices, Settings, Leave & RepoAdd")
struct DeviceAndSettingsOpsTests {
    @Test func devicePreservesFutureAgentFileKindsAndStates() throws {
        let json = """
            {"id":"node","name":"desk","platform":"macos","is_hub":false,"clients":[],"online":true,"local":true,"version":1,
             "node":{"version":"1","online":true,"agents":[],"agent_files":[{"agent":"sample","kind":"future_file","state":"future_state"}]}}
            """
        let device = try JSONDecoder().decode(Device.self, from: Data(json.utf8))
        let file = try #require(device.node?.agentFiles?.first)
        #expect(file.kind.rawValue == "future_file")
        #expect(file.state.rawValue == "future_state")
        let roundTrip = try JSONDecoder().decode(Device.self, from: JSONEncoder().encode(device))
        #expect(roundTrip == device)
    }

    @MainActor
    private func connectCoordinator(
        fixture: MockHubFixture,
        server: M1MockHubServer,
        httpTransport: (any HTTPTransport)? = nil,
        cache: (any DomainCacheStore)? = nil,
        credentials: InMemoryCredentialStore = InMemoryCredentialStore()
    ) async throws -> (AppCoordinator, DomainRecord) {
        let config = LocalConfigStore.inMemory()
        let coordinator = AppCoordinator(
            credentialStore: credentials,
            cache: cache,
            configStore: config,
            wsTransport: M1MockTransport(server: server),
            httpTransport: httpTransport
        )
        let record = try fixture.makeDomainRecord()
        try await coordinator.attachFixtureDomain(record, token: "tok-m1")
        let domain = try #require(coordinator.appStore.domain(id: record.id))
        let ready = Observations {
            domain.isReachable && domain.domainInfo != nil && !domain.devices.isEmpty && !domain.workspaces.isEmpty
        }
        for await connected in ready where connected { break }
        return (coordinator, record)
    }

    @Test
    @MainActor
    func deviceResourcesLiveRenameSettingsBackupAndRevokeWorkEndToEnd() async throws {
        let fixture = try MockHubFixture.loadDefault()
        let server = M1MockHubServer(fixture: fixture)
        let (coordinator, record) = try await connectCoordinator(fixture: fixture, server: server)

        // 1. Live toggle switches device_resources watch from false -> true -> false.
        await coordinator.setDeviceResourcesLive(true, domainID: record.id)
        #expect(coordinator.deviceResourcesLive == true)
        await coordinator.setDeviceResourcesLive(false, domainID: record.id)
        #expect(coordinator.deviceResourcesLive == false)
        let history = await server.resourceWatchLiveHistory
        #expect(history.contains(true))
        #expect(history.last == false)

        // 2. Rename device using optimistic version.
        let dev = try #require(coordinator.appStore.domain(id: record.id)?.devices.values.first)
        let renamedDevice = try await coordinator.renameDevice(domainID: record.id, deviceID: dev.id, to: "Studio Box")
        #expect(renamedDevice.name == "Studio Box")
        #expect(coordinator.appStore.domain(id: record.id)?.devices[dev.id]?.name == "Studio Box")

        // 3. Rename domain and verify DomainStore metadata updates too.
        let renamedDomain = try await coordinator.renameDomain(domainID: record.id, to: "Lab Hub")
        #expect(renamedDomain.name == "Lab Hub")
        #expect(coordinator.appStore.domain(id: record.id)?.record.name == "Lab Hub")
        #expect(try await coordinator.domainStore.domain(id: record.id)?.name == "Lab Hub")

        // 4. Update backup & connection settings.
        let newBackup = BackupSettings(auto: false, path: "/var/backups/cove", keepDaily: 14, keepWeekly: 8)
        let afterBackup = try await coordinator.updateBackupSettings(domainID: record.id, settings: newBackup)
        #expect(afterBackup.settings.backup.value == newBackup)

        let newConn = ConnectionSettings(attachmentMaxBytes: 1_073_741_824)
        let afterConn = try await coordinator.updateConnectionSettings(domainID: record.id, settings: newConn)
        #expect(afterConn.settings.connection.value == newConn)

        // 5. Immediate backup -> success, then backup returning `result_unknown` -> no replay, settled by request/get.
        let backedUp = try await coordinator.runBackup(domainID: record.id)
        #expect(backedUp?.backup.last?.ok == true)
        #expect(backedUp?.backup.last?.sizeBytes == 12_345_678)

        await server.setBackupUnknown(true)
        let unknownResult = try await coordinator.runBackup(domainID: record.id, requestID: "req-bk-1")
        #expect(unknownResult == nil)
        #expect(await server.backupRunCount == 2)
        #expect(coordinator.unknownRequest?.operation == .backupRun)
        #expect(coordinator.unknownRequest?.requestID == "req-bk-1")

        _ = await coordinator.checkUnknownRequest()
        #expect(coordinator.unknownRequest == nil)
        #expect(await server.backupRunCount == 2)
        #expect(await server.requestGetCount == 1)

        // 6. Revoke another paired client.
        let revocableClient = coordinator.appStore.domain(id: record.id)?.devices.values
            .flatMap(\.clients)
            .first(where: { !$0.current })
        if let targetClient = revocableClient {
            try await coordinator.revokeClient(domainID: record.id, clientID: targetClient.id)
            #expect(await server.revokedClientIDs == [targetClient.id])
            let stillPresent =
                coordinator.appStore.domain(id: record.id)?.devices.values
                .flatMap(\.clients)
                .contains(where: { $0.id == targetClient.id }) ?? false
            #expect(!stillPresent)
        }
    }

    @Test
    @MainActor
    func notifyPrefsRollbackLeaveDomainAndRepoAddWorkCleanly() async throws {
        let fixture = try MockHubFixture.loadDefault()
        let server = M1MockHubServer(fixture: fixture)
        let cache = InMemoryDomainCacheStore()
        let credentials = InMemoryCredentialStore()
        let http = ScriptedHTTPTransport { req, _, _ in
            #expect(req.method == "POST")
            #expect(req.path == "/auth/logout")
            return HTTPResponse(statusCode: 200, headers: [:], body: Data("{}".utf8))
        }

        let (coordinator, record) = try await connectCoordinator(
            fixture: fixture,
            server: server,
            httpTransport: http,
            cache: cache,
            credentials: credentials
        )

        // 1. Load & update notification switches, then verify rollback on error.
        let initial = try await coordinator.loadNotifyPrefs(domainID: record.id)
        #expect(initial.pending && initial.done && initial.error && initial.sound)

        let muted = NotifyPrefs(pending: true, done: false, error: true, sound: false)
        let saved = try await coordinator.updateNotifyPrefs(domainID: record.id, prefs: muted)
        #expect(saved == muted)
        #expect(coordinator.notifyPrefsByDomain[record.id] == muted)

        await server.setFailNotifyPrefs(true)
        let attempted = NotifyPrefs(pending: false, done: false, error: false, sound: false)
        await #expect(throws: Error.self) {
            _ = try await coordinator.updateNotifyPrefs(domainID: record.id, prefs: attempted)
        }
        #expect(coordinator.notifyPrefsByDomain[record.id] == muted)

        // 2. Paginated `fs/browse` + `path_denied` classification + `repo/add` updating worktree options.
        let dev = try #require(fixture.devices.first(where: { $0.node != nil }))
        let page1 = try await coordinator.browseDirectories(domainID: record.id, deviceID: dev.id, path: nil)
        #expect(page1.entries.count == 1)
        #expect(page1.entries[0].isGitRepo)
        #expect(page1.entries[0].workspaceID == "ws-app")
        #expect(page1.next == "page-2")
        let page2 = try await coordinator.browseDirectories(
            domainID: record.id,
            deviceID: dev.id,
            path: page1.currentPath,
            after: page1.next
        )
        #expect(page2.entries.count == 1)
        #expect(page2.next == nil)

        await server.setFailBrowsePathDenied(true)
        do {
            _ = try await coordinator.browseDirectories(domainID: record.id, deviceID: dev.id, path: "/root")
            Issue.record("Expected path_denied error")
        } catch {
            #expect(coordinator.classifyError(error) == .pathDenied)
        }

        let added = try await coordinator.addRepository(
            domainID: record.id,
            deviceID: dev.id,
            path: "/Users/alex/cove-app"
        )
        #expect(added.id == "ws-added-1")
        let domainModel = try #require(coordinator.appStore.domain(id: record.id))
        let projects = NewSessionWorld(domain: domainModel).projects(on: dev.id)
        #expect(projects.first?.id == fixture.workspaces.first(where: { $0.device == dev.id })?.id)
        let imported = try #require(projects.last)
        #expect(imported.id == "ws-added-1" && imported.mainCheckout?.id == "wt-added-main")

        // 3. Leave domain: calls POST /auth/logout, disconnects, clears credentials + cache + drafts + domain record.
        await coordinator.persistDraft("draft to wipe", key: "\(record.id)::sess-1")
        let revokedRemotely = await coordinator.leaveDomain(domainID: record.id)
        #expect(revokedRemotely)
        #expect(await http.capturedRequests().count == 1)
        #expect(await server.disconnectedCount >= 1)
        #expect(coordinator.appStore.domain(id: record.id) == nil)
        #expect(try await coordinator.domainStore.domain(id: record.id) == nil)
        #expect(try await coordinator.domainStore.credential(for: record.id) == nil)
        #expect(coordinator.preferences.drafts["\(record.id)::sess-1"] == nil)
        let cachedPartition = await cache.loadPartition(hubID: record.id)
        #expect(cachedPartition.topicItems.isEmpty)
    }

    @Test
    @MainActor
    func leaveDomainCleansLocalDataWhenHubIsUnreachable() async throws {
        let fixture = try MockHubFixture.loadDefault()
        let server = M1MockHubServer(fixture: fixture)
        let cache = InMemoryDomainCacheStore()
        let failingHTTP = ScriptedHTTPTransport { _, _, _ in
            throw ConnectionFailure.network("Offline")
        }
        let (coordinator, record) = try await connectCoordinator(
            fixture: fixture,
            server: server,
            httpTransport: failingHTTP,
            cache: cache
        )

        let revokedRemotely = await coordinator.leaveDomain(domainID: record.id)
        #expect(!revokedRemotely)
        #expect(coordinator.appStore.domain(id: record.id) == nil)
        #expect(try await coordinator.domainStore.domain(id: record.id) == nil)
        #expect(try await coordinator.domainStore.credential(for: record.id) == nil)
    }
}
