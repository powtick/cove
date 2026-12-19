import AgentBridgeKit
import Foundation

public enum SessionResumeBlock: Equatable, Sendable {
    case deviceRemoved, unsupported, deviceOffline
}

extension SessionDetailModel {
    /// Only a completed device list can distinguish an absent node from one that is still loading.
    public var resumeBlock: SessionResumeBlock? {
        guard header.isArchived else { return nil }
        if !header.deviceID.isEmpty, domainModel.cursors[TopicKey(topic: .devices)] != nil,
            domainModel.devices[header.deviceID]?.node == nil
        {
            return .deviceRemoved
        }
        if !header.isResumable || resumeRejected { return .unsupported }
        if !(resumePreview?.deviceOnline ?? header.deviceOnline) { return .deviceOffline }
        return nil
    }

    public var offersRestore: Bool {
        switch resumeBlock {
        case nil, .deviceOffline: header.isArchived
        case .deviceRemoved, .unsupported: false
        }
    }

    public var resumeMenuConfig: ComposerConfig {
        // Archived config can still describe the removed provider's catalogue.
        let launch = domainModel.launchOptions(deviceID: header.deviceID, agentID: header.agentID)
        return ComposerConfig(launch: launch, selections: [:])
    }

    private var replacementReady: Bool {
        resumePreview?.serviceRemoved != true
            || (!modelMenu.loading && modelMenu.selection != nil)
    }

    public var canRestore: Bool {
        header.domainReachable && resumeBlock == nil && !isResuming && replacementReady
    }

    // MARK: Session Lifecycle, Rewind, Fork, Unknown Outcome & File Search

    /// Renames the session (`session/set_meta`); ignores empty or unchanged titles (`flows.md`).
    public func rename(to newTitle: String) async {
        let trimmed = newTitle.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed != header.title else { return }
        do {
            let params = SessionSetMetaParams(
                session: sessionID,
                title: .value(trimmed),
                idempotencyKey: UUIDv7.generate()
            )
            try await client.callABPVoid(.sessionSetMeta(params))
            await refreshFromClient()
        } catch {
            failure = SessionFailure(action: .rename, error: error, machine: header.deviceName)
        }
    }

    /// Terminates and archives the session (`session/close`).
    public func closeSession() async -> Bool {
        guard !isClosing else { return false }
        isClosing = true
        failure = nil
        defer { isClosing = false }
        do {
            let params = SessionCloseParams(
                session: sessionID,
                mode: .terminate,
                idempotencyKey: UUIDv7.generate()
            )
            try await client.callABPVoid(.sessionClose(params))
            await refreshFromClient()
            return true
        } catch {
            failure = SessionFailure(action: .close, error: error, machine: header.deviceName)
            return false
        }
    }

    /// Queries `_cove/session/resume_preview` to determine whether checkout or location choice is needed.
    public func loadResumePreview() async {
        do {
            let result = try await client.call(
                CoveOps.sessionResumePreview,
                SessionResumePreviewParams(session: sessionID)
            )
            let needs: SessionResumePreview.Needs
            switch result.needs {
            case .checkout: needs = .checkout
            case .location: needs = .location
            default: needs = .ready
            }
            resumeRejected = false
            resumePreview = SessionResumePreview(
                needs: needs,
                branch: result.branch,
                deviceOnline: result.deviceOnline,
                serviceRemoved: result.serviceRemoved
            )
        } catch CoveCallError.rpc(let error) where error.matches(.notResumable) {
            resumePreview = nil
            resumeRejected = true
        } catch {
            failure = SessionFailure(action: .resume, error: error, machine: header.deviceName)
        }
    }

    /// Resumes an archived session (`_cove/session/resume`), surfacing `result_unknown` without replaying.
    public func resumeSession(location: ResumeLocationChoice? = nil) async -> Bool {
        guard !isResuming, replacementReady else { return false }
        let removed = resumePreview?.serviceRemoved == true
        let replacement = removed ? modelMenu.selection : nil
        resumingSince = domainModel.now()
        defer { resumingSince = nil }
        failure = nil
        unknownRequest = nil
        let requestID = UUIDv7.generate()
        let wireLocation: SessionResumeParams.Location? = location.map {
            $0 == .main ? .main : .newBranch
        }
        do {
            _ = try await client.call(
                CoveOps.sessionResume,
                SessionResumeParams(
                    requestID: requestID,
                    session: sessionID,
                    location: wireLocation,
                    // Preserve a valid service. When it is gone, explicit null selects the subscription.
                    service: removed ? Patch(replacement?.service) : .absent,
                    config: replacement?.applying()
                )
            )
            resumePreview = nil
            modelMenu.clearSelection()
            await refreshFromClient()
            return true
        } catch CoveCallError.rpc(let rpcError) where rpcError.matches(.notResumable) {
            resumePreview = nil
            resumeRejected = true
            return false
        } catch CoveCallError.rpc(let rpcError) where rpcError.matches(.resultUnknown) {
            let trackedID = rpcError.unknownRequestID ?? requestID
            unknownRequest = UnknownRequestNotice(
                domainID: domainID,
                requestID: trackedID,
                operation: .resumeSession,
                state: .unknown
            )
            return false
        } catch {
            failure = SessionFailure(action: .resume, error: error, machine: header.deviceName)
            return false
        }
    }

    /// Checks a pending `result_unknown` request via `_cove/request/get` without replaying it.
    public func checkUnknownRequest() async {
        guard var notice = unknownRequest, !notice.isChecking else { return }
        notice.isChecking = true
        unknownRequest = notice
        do {
            let resolved = try await SessionWorkspaceService.checkRequestStatus(
                client: client,
                requestID: notice.requestID
            )
            notice.isChecking = false
            notice.state = resolved
            if case .done = resolved {
                unknownRequest = nil
                resumePreview = nil
                await refreshFromClient()
            } else {
                unknownRequest = notice
            }
        } catch {
            notice.isChecking = false
            unknownRequest = notice
            failure = SessionFailure(action: .open, error: error, machine: header.deviceName)
        }
    }

    /// Dismisses the `result_unknown` status banner.
    public func dismissUnknownRequest() {
        unknownRequest = nil
    }

    private var canPreviewHistory: Bool {
        activePreview == nil && !historyActionPending && !header.isCached && !header.isArchived
            && visibleComposerBlock == nil
    }

    /// Pending local messages live outside `turns`. ABP's inclusive target is the next confirmed turn.
    public func rewindTarget(after turnID: String) -> String? {
        guard canPreviewHistory, header.capabilities.canRewind, !header.isWorking,
            let index = turns.firstIndex(where: { $0.id == turnID }), index + 1 < turns.count
        else { return nil }
        return turns[index + 1].id
    }

    /// Keep the selected turn as the preview divider and remove the turns after it.
    public func previewRewind(to turnID: String) async {
        guard let target = rewindTarget(after: turnID) else { return }
        historyActionPending = true
        defer { historyActionPending = false }
        failure = nil
        do {
            let preview: RewindPreview = try await client.callABP(
                .sessionRewind(SessionRewindParams(session: sessionID, to: target, preview: true))
            )
            let canRestoreFiles = preview.files.contains(.restore)
            activePreview = .rewind(
                turnID: turnID,
                token: preview.token,
                affectedTurnIDs: preview.turns,
                canRestoreFiles: canRestoreFiles,
                returnsText: preview.returnsText
            )
            // components §6: the switch starts on; an agent that can't put files back has no switch.
            rewindRestoresFiles = canRestoreFiles
        } catch {
            failure = SessionFailure(action: .rewind, error: error, machine: header.deviceName)
        }
    }

    /// Confirms the active rewind preview (`session/rewind { token }`), files as `rewindRestoresFiles` says.
    public func confirmRewind() async {
        guard case .rewind(_, let token, let affected, let canRestoreFiles, let returnsText) = activePreview else {
            return
        }
        activePreview = nil
        historyActionPending = true
        defer { historyActionPending = false }
        failure = nil
        do {
            let params = SessionRewindParams(
                session: sessionID,
                token: token,
                files: canRestoreFiles && rewindRestoresFiles ? .restore : .keep,
                idempotencyKey: UUIDv7.generate()
            )
            let epoch = currentEpoch
            let removed = Set(affected)
            try await client.confirmRewind(params, epoch: epoch, removed: removed)
            if currentEpoch == epoch { turns.removeAll { removed.contains($0.id) } }
            if let returnsText, !returnsText.isEmpty, draftText.isEmpty {
                draftText = returnsText
            }
        } catch {
            failure = SessionFailure(action: .rewind, error: error, machine: header.deviceName)
        }
    }

    public func canFork(at turnID: String) -> Bool {
        guard canPreviewHistory, header.capabilities.canFork else { return false }
        return turns.last?.id == turnID || (header.capabilities.canForkEarlier && turns.contains { $0.id == turnID })
    }

    /// Previews forking a new session from `turnID` (`session/fork { preview: true }`).
    public func previewFork(at turnID: String) async {
        guard canFork(at: turnID) else { return }
        historyActionPending = true
        defer { historyActionPending = false }
        failure = nil
        do {
            let preview: ForkPreview = try await client.callABP(
                .sessionFork(SessionForkParams(session: sessionID, at: turnID, preview: true))
            )
            activePreview = .fork(turnID: turnID, token: preview.token, keptTurnCount: preview.turns)
        } catch {
            failure = SessionFailure(action: .fork, error: error, machine: header.deviceName)
        }
    }

    /// Confirms the active fork preview and returns the newly created session ID (`session/fork { token }`).
    public func confirmFork() async -> String? {
        guard case .fork(_, let token, let kept) = activePreview else { return nil }
        activePreview = nil
        historyActionPending = true
        defer { historyActionPending = false }
        failure = nil
        do {
            let params = SessionForkParams(
                session: sessionID,
                token: token,
                idempotencyKey: UUIDv7.generate()
            )
            return try await client.confirmFork(params, kept: kept)
        } catch {
            failure = SessionFailure(action: .fork, error: error, machine: header.deviceName)
            return nil
        }
    }
}
