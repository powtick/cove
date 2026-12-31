import Foundation

extension AppCoordinator {
    /// Closes a live session from the list immediately (`design/README.md` 2026-12-05: no confirmation dialog).
    public func closeSession(_ scopedID: ScopedSessionID) async {
        guard closingSessions.insert(scopedID).inserted else { return }
        defer { closingSessions.remove(scopedID) }
        lastActionError = nil
        guard let client = client(for: scopedID.domainID) else {
            lastActionError = CoveCallError.notConnected.localizedDescription
            return
        }
        do {
            try await SessionWorkspaceService.closeSession(client: client, sessionID: scopedID.sessionID)
        } catch {
            if appStore.selectedDomainID == scopedID.domainID { lastActionError = error.localizedDescription }
        }
    }

    /// Restores an archived session from the list; returns `false` if location must be picked in detail view
    /// or if the hub returned `result_unknown` (surfaced via ``unknownRequest`` without replaying).
    public func quickResumeSession(_ scopedID: ScopedSessionID) async -> Bool {
        guard let client = client(for: scopedID.domainID) else { return false }
        let requestID = UUIDv7.generate()
        do {
            return try await SessionWorkspaceService.quickResumeSession(
                client: client,
                sessionID: scopedID.sessionID,
                requestID: requestID
            )
        } catch CoveCallError.rpc(let rpcError) where rpcError.matches(.resultUnknown) {
            unknownRequest = UnknownRequestNotice(
                domainID: scopedID.domainID,
                requestID: rpcError.unknownRequestID ?? requestID,
                operation: .resumeSession,
                state: .unknown
            )
            return false
        } catch {
            if appStore.selectedDomainID == scopedID.domainID { lastActionError = error.localizedDescription }
            return false
        }
    }

    /// Make the checkout immediately reusable even if its workspace update is still in flight.
    func retain(keptWorktree kept: Worktree, in projectID: String, domainID: String) {
        guard let runtime = runtimes[domainID] else { return }
        if var workspace = runtime.model.workspaces[projectID],
            !workspace.worktrees.contains(where: { $0.id == kept.id })
        {
            workspace.worktrees.append(kept)
            runtime.model.upsertWorkspace(workspace)
        }
        runtime.startRefetch(for: TopicKey(topic: .worktrees))
    }

    /// Creates a new session and returns its ``ScopedSessionID``, or `nil` when the hub returned
    /// `result_unknown { request_id }` (recorded in ``unknownRequest`` and never auto-replayed).
    public func createSession(
        domainID: String,
        deviceID: String,
        agentID: String,
        place: Place?,
        promptText: String,
        attachments: [DraftAttachmentItem] = [],
        modelSelection: ModelSelection? = nil,
        config: [String: String]? = nil,
        purpose: SessionPurpose = .itself,
        repos: [TopicRepoInput]? = nil,
        onCopy: ((SessionLaunchProgress.CreatingSession.Copy?) -> Void)? = nil
    ) async throws -> ScopedSessionID? {
        guard let client = client(for: domainID) else {
            throw CoveCallError.notConnected
        }
        unknownRequest = nil
        let requestID = UUIDv7.generate()
        let domain = appStore.domain(id: domainID)
        if place == nil { domain?.copyObservers[requestID] = onCopy }
        defer { domain?.copyObservers[requestID] = nil }
        do {
            let created = try await SessionWorkspaceService.createSession(
                client: client,
                deviceID: deviceID,
                agentID: agentID,
                place: place,
                promptText: promptText,
                attachments: attachments,
                modelSelection: modelSelection,
                config: config,
                requestID: requestID,
                purpose: purpose, repos: repos
            )
            if purpose == .itself { await persistDraft("", key: LocalPreferences.newSessionDraftKey) }
            if let topic = created.topic { appStore.domain(id: domainID)?.accept(topic) }
            return ScopedSessionID(domainID: domainID, sessionID: created.session)
        } catch CoveCallError.rpc(let rpcError) where rpcError.matches(.resultUnknown) {
            unknownRequest = UnknownRequestNotice(
                domainID: domainID,
                requestID: rpcError.unknownRequestID ?? requestID,
                operation: .createSession,
                state: .unknown
            )
            unknownRequest?.submittedDraft = .init(
                agent: agentID, text: promptText, attachmentIDs: attachments.map(\.id))
            return nil
        }
    }

    /// Checks a pending `result_unknown` request via `_cove/request/get` without replaying it.
    ///
    /// Returns the newly created ``ScopedSessionID`` when a `.createSession` request settles to `.done`.
    public func checkUnknownRequest() async -> ScopedSessionID? {
        guard var notice = unknownRequest, !notice.isChecking else { return nil }
        guard let client = client(for: notice.domainID) else { return nil }
        notice.isChecking = true
        unknownRequest = notice
        do {
            let resolved = try await SessionWorkspaceService.checkRequestStatus(
                client: client,
                requestID: notice.requestID
            )
            guard unknownRequest?.id == notice.id else { return nil }
            notice.isChecking = false
            notice.state = resolved
            if case .done(let sessionID) = resolved {
                unknownRequest = nil
                if notice.operation == .createSession {
                    if let submitted = notice.submittedDraft {
                        newSessionModel?.confirm(submitted)
                        await rememberLastAgent(submitted.agent)
                    }
                    await persistDraft(newSessionModel?.draftText ?? "", key: LocalPreferences.newSessionDraftKey)
                    if let sessionID {
                        return ScopedSessionID(domainID: notice.domainID, sessionID: sessionID)
                    }
                } else if notice.operation == .backupRun {
                    runtimes[notice.domainID]?.startRefetch(for: TopicKey(topic: .domain))
                }
                return nil
            }
            unknownRequest = notice
            return nil
        } catch {
            guard unknownRequest?.id == notice.id else { return nil }
            notice.isChecking = false
            unknownRequest = notice
            if appStore.selectedDomainID == notice.domainID { lastActionError = error.localizedDescription }
            return nil
        }
    }

    /// Dismisses the coordinator-level `result_unknown` status banner.
    public func dismissUnknownRequest() {
        unknownRequest = nil
    }

    /// Browses subdirectories on a device via `_cove/fs/browse` with optional pagination cursor.
    public func browseDirectories(
        domainID: String,
        deviceID: String,
        path: String? = nil,
        after: String? = nil
    ) async throws -> ImportFolderPage {
        guard let client = client(for: domainID) else {
            throw CoveCallError.notConnected
        }
        let platform = runtimes[domainID]?.model.devices[deviceID]?.platform ?? .linux
        return try await SessionWorkspaceService.browseDirectories(
            client: client,
            deviceID: deviceID,
            path: path,
            after: after,
            platform: platform
        )
    }

    /// Classifies an action error into a localized-friendly category without exposing `AgentBridgeKit` (C11).
    public func classifyError(_ error: any Error) -> CoveActionErrorKind {
        SessionWorkspaceService.classifyError(error)
    }
}
