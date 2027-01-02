import AgentBridgeKit
import Foundation

enum ItemContentError: Error {
    case incompletePage
}

/// The bytes retained for a tool field, with the original length even when capped.
public struct LoadedItemContent: Sendable {
    public let text: String
    public let totalBytes: Int
    public var isTruncated: Bool { text.utf8.count < totalBytes }
}

extension SessionDetailModel {
    // MARK: History & Full Content

    /// Loads one older page of turns via `session/history`.
    public func loadOlderHistory(turns limit: Int = SharedConstants.sessionTailTurns) async {
        guard hasMoreBefore, let before = beforeCursor, !isLoadingHistory else { return }
        historyFailed = false
        isLoadingHistory = true
        defer { isLoadingHistory = false }
        do {
            let params = HistoryParams(session: sessionID, before: before, turns: limit, epoch: currentEpoch)
            let _: HistoryResult = try await client.callABP(.sessionHistory(params))
            await refreshFromClient()
        } catch {
            historyFailed = true
        }
    }

    public var canReadItemContent: Bool { background.snapshot.capabilities.supports("item.full_content@1") }

    public func fullDiff(_ diff: TimelineDiff, itemID: String) async throws -> TimelineDiff {
        guard diff.canFetch else { return diff }
        var edits = diff.pending
        for index in edits.indices where edits[index].readable {
            let content = try await fetchFullContent(itemID: itemID, field: edits[index].field)
            guard edits[index].value?.bytes == content.totalBytes else { throw ItemContentError.incompletePage }
            edits[index].replaceValue(with: content)
        }
        return SessionProjector.parseDiff(id: diff.id, edits: edits)
    }

    /// Advance by returned UTF-8 bytes. The final request cannot exceed the remaining budget.
    public func fetchFullContent(itemID: String, field: String) async throws -> LoadedItemContent {
        guard let defaultLimit = SharedConstants.defaults.itemContentMaxBytes else {
            throw ItemContentError.incompletePage
        }
        let limit = min(domainModel.constants.itemContentMaxBytes ?? defaultLimit, defaultLimit)
        var offset = 0
        var total: Int?
        var collected = ""
        while true {
            try Task.checkCancellation()
            let length = min(256 * 1024, limit - offset)
            let params = ItemContentParams(
                session: sessionID, item: itemID, field: field, offset: offset, length: length)
            let chunk: ItemContentResult = try await client.callABP(.itemContent(params))
            let next = offset + chunk.text.utf8.count
            // ABP returns whole UTF-8 scalars. The last 1–3 bytes may not fit the next scalar.
            let boundary = next == offset && length < 4 && chunk.totalBytes > limit
            guard chunk.offset == offset, total == nil || total == chunk.totalBytes,
                next <= offset + length, next <= chunk.totalBytes, chunk.eof == (next == chunk.totalBytes),
                next > offset || chunk.eof || boundary
            else { throw ItemContentError.incompletePage }
            collected.append(chunk.text)
            if chunk.eof || next == limit || boundary {
                return LoadedItemContent(text: collected, totalBytes: chunk.totalBytes)
            }
            total = chunk.totalBytes
            offset = next
        }
    }

    // MARK: Prompts, Commands, Queue & Controls

    /// Restarts only the queue; the hub never resends an input of unknown delivery.
    public func resumeQueue() async {
        guard header.canSendPrompt, header.capabilities.canResumeQueue, header.queuePause == .paused,
            !awaitingResend
        else { return }
        failure = nil
        do {
            try await client.callABPVoid(.inputResume(InputResumeParams(session: sessionID)))
            await refreshFromClient()
        } catch {
            failure = SessionFailure(action: .resumeQueue, error: error, machine: header.deviceName)
        }
    }

    /// Steers a queued message immediately into the running turn (`input/send_now`).
    public func steerQueuedInput(id inputID: String) async {
        guard !awaitingResend, header.queuePause == nil,
            queuedInputs.contains(where: { $0.id == inputID && $0.canSteer })
        else { return }
        failure = nil
        do {
            try await client.callABPVoid(.inputSendNow(InputSendNowParams(session: sessionID, inputID: inputID)))
            await refreshFromClient()
        } catch {
            await queueFailed(.steer, inputID, error)
        }
    }

    private func queueFailed(_ action: SessionFailure.Action, _ inputID: String, _ error: any Error) async {
        failure = SessionFailure(action: action, error: error, machine: header.deviceName)
        lateInput = SessionFailure.rpcError(error)?.name == InputErrorName.notEditable ? inputID : nil
        await refreshFromClient()
    }

    /// The agent can take a message out of its queue just as it is tapped. It stands in the conversation then, which
    /// says all there is to say: nothing failed.
    func settleLateInput() {
        guard let id = lateInput, !queuedInputs.contains(where: { $0.id == id }) else { return }
        if failure?.action == .steer || failure?.action == .withdraw { failure = nil }
        lateInput = nil
    }

    /// Withdraws a queued message and restores its text into the draft box (`flows.md` §3).
    public func cancelQueuedInput(id inputID: String) async {
        if let index = localQueue.firstIndex(where: { $0.bubble.id == inputID && $0.deferred }) {
            let held = localQueue.remove(at: index)
            queuedInputs.removeAll { $0.id == inputID }
            if !held.bubble.text.isEmpty {
                draftText = draftText.isEmpty ? held.bubble.text : "\(held.bubble.text)\n\(draftText)"
            }
            attachments.insert(contentsOf: held.originalAttachments, at: 0)
            return
        }
        guard let row = queuedInputs.first(where: { $0.id == inputID && $0.editable }) else { return }
        let all = row.input?.native == true && header.capabilities.recallAll
        failure = nil
        do {
            let result: InputCancelResult = try await client.callABP(
                .inputCancel(InputCancelParams(session: sessionID, inputID: inputID, all: all ? true : nil)))
            restoreInputs(result.returned ?? [row.input].compactMap { $0 })
            await refreshFromClient()
        } catch {
            await queueFailed(.withdraw, inputID, error)
        }
    }

    /// Only an acknowledged withdrawal on this device can restore a message.
    func restoreInputs(_ inputs: [PendingInput]) {
        guard !inputs.isEmpty else { return }
        let text = inputs.map { SessionProjector.letterText(SessionProjector.extractText(from: $0.parts), ext: $0.ext) }
        draftText = (text + [draftText]).filter { !$0.isEmpty }.joined(separator: "\n")
        let files = inputs.flatMap { SessionProjector.extractTimelineAttachments(from: $0.parts, inputID: $0.id) }
        attachments.insert(
            contentsOf: files.compactMap { file -> DraftAttachmentItem? in
                guard let ref = file.ref else { return nil }
                return DraftAttachmentItem(
                    id: file.id, name: file.name, mime: file.mime ?? "application/octet-stream",
                    sizeBytes: file.sizeBytes ?? 0, isImage: file.isImage, sendAsFile: !file.isImage, data: Data(),
                    state: .uploaded(ref: ref, partKind: file.isImage ? .image : .attachment))
            }, at: 0)
        let ids = Set(inputs.map(\.id))
        queuedInputs.removeAll { ids.contains($0.id) }
    }

    /// Whether there is a turn to stop, also while it waits for an answer.
    public var canInterrupt: Bool {
        header.capabilities.canInterrupt && !header.isCached
            && (header.isWorking || (pendingCard != nil && turns.contains { $0.status == .running }))
    }

    /// Interrupts the turn that runs or waits for an answer (`session/interrupt`).
    public func interrupt() async {
        guard canInterrupt, !isInterrupting else { return }
        isInterrupting = true
        failure = nil
        do {
            let activeTurn = turns.last(where: { $0.status == .running })?.id
            let params = SessionInterruptParams(
                session: sessionID,
                turn: activeTurn,
                idempotencyKey: UUIDv7.generate()
            )
            let result: SessionInterruptResult = try await client.callABP(.sessionInterrupt(params))
            restoreInputs(result.returned ?? [])
            await refreshFromClient()
        } catch {
            isInterrupting = false
            failure = SessionFailure(action: .interrupt, error: error, machine: header.deviceName)
        }
    }

    /// Updates one session setting (`model`, `effort`, `mode`) via `session/set_config`.
    public func setConfigOption(id optionID: String, value: String) async {
        guard !header.isCached else { return }
        guard !header.isWorking, pendingCard == nil else {
            failure = SessionFailure(action: .changeSetting, reason: .agentBusy)
            return
        }
        failure = nil
        do {
            let params = SessionSetConfigParams(
                session: sessionID,
                id: optionID,
                value: value,
                idempotencyKey: UUIDv7.generate()
            )
            let _: JSONValue = try await client.callABP(.sessionSetConfig(params))
            await refreshFromClient()
        } catch {
            failure = SessionFailure(action: .changeSetting, error: error, machine: header.deviceName)
        }
    }

    // MARK: Interactions

    public var isResponding: Bool { answers.isSubmitting }
    public var answerFailure: SessionFailure? { answers.answerFailure }

    public func respond(to card: PendingInteractionCard, with answer: InteractionAnswer) async {
        guard
            let request = answers.begin(
                answer, to: card, current: pendingCard, session: sessionID, device: localDeviceLabel,
                key: UUIDv7.generate()
            )
        else { return }
        failure = nil
        do {
            let _: JSONValue = try await client.callABP(.interactionRespond(request))
            if answers.finish(request, error: nil, machine: header.deviceName) {
                background.retire(request)
                pendingCard = nil
            }
            await refreshFromClient()
        } catch {
            if answers.finish(request, error: error, machine: header.deviceName) {
                failure = answerFailure
            }
        }
    }
}
