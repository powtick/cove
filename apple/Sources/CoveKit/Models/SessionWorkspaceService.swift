import AgentBridgeKit
import Foundation

/// Reasons in a lifecycle agent's availability report.
enum AgentUnavailableReason {
    static let notInstalled = "not_installed"
    static let authRequired = "auth_required"
}

/// High-level CoveKit service executing session creation, directory browsing,
/// and list-level session operations while hiding `AgentBridgeKit` from SwiftUI views (C11).
public enum SessionWorkspaceService {
    /// Devices with a node in this domain, with their agents in picker order.
    ///
    /// Prefers live ABP `hosts/list` `bridge.lifecycle@1` agent capabilities (including launch config
    /// choices and availability reasons), falling back to `device.node.agents` before `hosts/list` arrives.
    @MainActor
    public static func deviceOptions(in domain: DomainModel) -> [NewSessionDeviceOption] {
        domain.devices.values.compactMap { device in
            let hostInfo = domain.host(forDeviceID: device.id)
            guard device.node != nil || hostInfo != nil else { return nil }
            let agents = extractAgents(hostInfo: hostInfo, nodeAgents: device.node?.agents ?? [])
            let hostConnected = hostInfo.map { $0.status.normalized == .connected } ?? true
            return NewSessionDeviceOption(
                domainID: domain.id,
                deviceID: device.id,
                deviceName: device.name,
                platform: device.platform,
                online: domain.isReachable && device.nodeOnline && hostConnected,
                agents: agents
            )
        }
    }

    /// Before hosts/list there is no form capability on a device probe. Keep chat as the default.
    static func legacyTerminalAgent(_ id: String) -> Bool {
        id == "shell"  // check-code: allow-agent-name DeviceAgent has no terminal-only flag.
    }

    static func extractAgents(
        hostInfo: HostInfo?,
        nodeAgents: [DeviceAgent]
    ) -> [NewSessionAgentOption] {
        let nodeByID = Dictionary(
            nodeAgents.map { ($0.agent, $0) },
            uniquingKeysWith: { _, latest in latest }
        )
        if let lifecycle = hostInfo?.capabilities?["bridge.lifecycle@1"],
            case .array(let rawAgents) = lifecycle["agents"],
            !rawAgents.isEmpty
        {
            return rawAgents.compactMap { entry -> NewSessionAgentOption? in
                guard let id = entry["id"]?.stringValue, !id.isEmpty else { return nil }
                let name = entry["name"]?.stringValue ?? nodeByID[id]?.name ?? id
                let launchConfig: [SessionConfigOption]
                if case .array(let rawConfig) = entry["config"] {
                    launchConfig = rawConfig.compactMap { item in
                        guard let decoded = try? item.decode(as: ConfigOption.self) else { return nil }
                        return SessionProjector.projectConfigOption(decoded)
                    }
                } else {
                    launchConfig = []
                }

                let reasons: [String]
                if case .array(let rawReasons) = entry["unavailable"]?["reasons"] {
                    reasons = rawReasons.compactMap(\.stringValue)
                } else {
                    reasons = []
                }

                let installed =
                    !reasons.contains(AgentUnavailableReason.notInstalled) && (nodeByID[id]?.installed ?? true)
                // ABP's "terminal" form also carries chat agents; the shell has no chat launch configuration.
                let isTerminalOnly = launchConfig.isEmpty && legacyTerminalAgent(id)

                return NewSessionAgentOption(
                    id: id,
                    name: name,
                    isTerminalOnly: isTerminalOnly,
                    installed: installed,
                    unavailableReasons: reasons,
                    launchConfig: isTerminalOnly ? [] : Self.launchOptions(launchConfig)
                )
            }
        }

        return nodeAgents.map { agent in
            var reasons: [String] = []
            if !agent.installed {
                reasons.append(AgentUnavailableReason.notInstalled)
            } else if agent.login.state == .required || agent.login.state == .expired {
                reasons.append(AgentUnavailableReason.authRequired)
            }
            let isTerminalOnly = legacyTerminalAgent(agent.agent)
            return NewSessionAgentOption(
                id: agent.agent,
                name: agent.name,
                isTerminalOnly: isTerminalOnly,
                installed: agent.installed,
                unavailableReasons: reasons,
                launchConfig: []
            )
        }
    }

    /// A launch menu supplies choices. Only a running session can confirm its current model.
    static func launchOptions(_ options: [SessionConfigOption]) -> [SessionConfigOption] {
        options.map { option in
            let value: String?
            switch option.category {
            case .model, .effort:
                value = nil
            case .mode:
                value = option.choices.first(where: \.fullAccess)?.value ?? option.value
            case .other:
                return option
            }
            return SessionConfigOption(
                id: option.id, category: option.category, label: option.label, value: value,
                choices: option.choices, settable: option.settable)
        }
    }

    /// Build the first input once. Its id also identifies the bubble while the session opens.
    static func firstInput(promptText: String, attachments: [DraftAttachmentItem]) -> FirstInput? {
        var parts: [InputPart] = []
        let trimmed = promptText.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty {
            parts.append(.text(trimmed))
        }
        for item in attachments {
            if case .uploaded(let ref, let kind) = item.state {
                switch kind {
                case .image:
                    parts.append(.image(InputPart.Image(ref: ref, mime: item.mime, name: item.name)))
                case .attachment:
                    parts.append(.attachment(InputPart.AttachmentPart(ref: ref, name: item.name, mime: item.mime)))
                }
            }
        }

        return parts.isEmpty ? nil : FirstInput(inputID: UUIDv7.generate(), parts: parts)
    }

    /// Creates a new session on a device via `_cove/session/create` (a new worktree is made in the same call).
    public static func createSession(
        client: DomainClient,
        deviceID: String,
        agentID: String,
        place: Place?,
        firstInput: FirstInput,
        modelSelection: ModelSelection? = nil,
        config: [String: String]? = nil,
        requestID: String = UUIDv7.generate(),
        purpose: SessionPurpose = .itself,
        repos: [TopicRepoInput]? = nil
    ) async throws -> (session: String, topic: SessionTopic?) {
        let settings = modelSelection?.applying(to: config) ?? config
        let service = modelSelection?.service
        switch purpose {
        case .itself:
            guard let place else { throw CoveCallError.encodingFailed("A session needs a place") }
            let result = try await client.call(
                CoveOps.sessionCreate,
                SessionCreateParams(
                    requestID: requestID, device: deviceID, agent: agentID, place: place, config: settings,
                    service: service, firstInput: firstInput))
            return (result.session.id, nil)
        case .topic(let name):
            let result = try await client.call(
                CoveOps.topicStart,
                TopicStartParams(
                    requestID: requestID, device: deviceID, agent: agentID, place: place, config: settings,
                    service: service, firstInput: firstInput, topicName: name, repos: repos))
            return (result.session.id, result.topic)
        case .replace(let topic, let main):
            let result = try await client.call(
                CoveOps.topicReplace,
                TopicReplaceParams(
                    requestID: requestID, device: deviceID, agent: agentID, place: place, config: settings,
                    service: service, firstInput: firstInput, topic: topic, replaces: main))
            return (result.session.id, result.topic)
        }
    }

    /// Lists subdirectories on a device via `_cove/fs/browse` for Import Project.
    public static func browseDirectories(
        client: DomainClient,
        deviceID: String,
        path: String? = nil,
        after: String? = nil,
        limit: Int? = nil,
        platform: Device.Platform = .linux
    ) async throws -> ImportFolderPage {
        let result = try await client.call(
            CoveOps.fsBrowse,
            FsBrowseParams(device: deviceID, path: path, after: after, limit: limit)
        )
        let entries = result.items.map { item in
            let full = DevicePath.join(result.path, item.name, platform: platform)
            return DirectoryEntryItem(name: item.name, path: full, isGitRepo: item.isRepo, workspaceID: item.workspace)
        }
        let drives = (result.drives ?? []).map { drive in
            DirectoryEntryItem(name: drive.path, path: drive.path, isGitRepo: false, workspaceID: drive.workspace)
        }
        return ImportFolderPage(
            path: result.path, platform: platform, imported: result.workspace != nil,
            folders: entries, next: result.next, drives: drives)
    }

    /// Every branch of a repository via `_cove/repo/branches`, page after page.
    public static func repoBranches(client: DomainClient, workspaceID: String) async throws -> [RepoBranch] {
        var items: [RepoBranch] = []
        var after: String?
        repeat {
            let page = try await client.call(
                CoveOps.repoBranches, RepoBranchesParams(workspace: workspaceID, after: after))
            items += page.items
            after = page.next
        } while after != nil
        return items
    }

    /// Registers a directory or repository on a device via `_cove/repo/add`.
    public static func registerRepository(
        client: DomainClient,
        deviceID: String,
        path: String,
        create: Bool = false
    ) async throws -> CoveWorkspace {
        let result = try await client.call(
            CoveOps.repoAdd,
            RepoAddParams(device: deviceID, path: path, create: create ? true : nil)
        )
        return result.workspace
    }

    /// Classifies an RPC or transport error into a presentation-friendly ``CoveActionErrorKind`` (C11).
    public static func classifyError(_ error: any Error) -> CoveActionErrorKind {
        if let callError = error as? CoveCallError { return callError.presentation }
        if let rpc = error as? CoveRPCError { return CoveCallError.rpc(rpc).presentation }
        return .message(error.localizedDescription)
    }

    /// Closes a session from the home screen list (`session/close`).
    public static func closeSession(client: DomainClient, sessionID: String) async throws {
        let params = SessionCloseParams(
            session: sessionID,
            mode: .terminate,
            idempotencyKey: UUIDv7.generate()
        )
        try await client.callABPVoid(.sessionClose(params))
    }

    /// Resumes an archived session directly from the list; returns `false` if location selection is required first.
    public static func quickResumeSession(
        client: DomainClient,
        sessionID: String,
        requestID: String = UUIDv7.generate()
    ) async throws -> Bool {
        let preview = try await client.call(
            CoveOps.sessionResumePreview,
            SessionResumePreviewParams(session: sessionID)
        )
        guard preview.needs != .location && !preview.serviceRemoved else {
            return false
        }
        _ = try await client.call(
            CoveOps.sessionResume,
            SessionResumeParams(requestID: requestID, session: sessionID)
        )
        return true
    }

    /// Queries `_cove/request/get` to check whether a `result_unknown` request has settled (`api.md` §1.4).
    public static func checkRequestStatus(
        client: DomainClient,
        requestID: String
    ) async throws -> UnknownRequestState {
        let res = try await client.call(
            CoveOps.requestGet,
            RequestGetParams(requestID: requestID)
        )
        switch res.state {
        case .pending, .dispatched:
            return .pending
        case .unknown:
            return .unknown
        case .done:
            let sessionID = res.result?["session"]?["id"]?.stringValue
            return .done(sessionID: sessionID)
        case .failed:
            let message = res.error?.message ?? res.error?.name ?? "Request failed"
            return .failed(message: message)
        default:
            return .unknown
        }
    }
}
