import AgentBridgeKit
import Foundation

extension SessionDetailModel {
    internal struct HeldMessage {
        let bubble: SendingMessageProjection
        let request: Command
        var originalAttachments: [DraftAttachmentItem] = []
        var deferred = true

        var queueRow: QueuedInputProjection {
            // One on its way to the hub can't be withdrawn until the hub has it.
            QueuedInputProjection(
                id: bubble.id, text: bubble.text, attachmentCount: bubble.attachments.count, editable: deferred)
        }
    }

    /// Sends or queues the current draft text and uploaded attachments.
    ///
    /// Capture the method and input ID once so a command behind another send cannot turn into
    /// a prompt if the command list changes before the queue drains.
    public func sendCurrentDraft() async {
        // states.md §2: while the connection notice is still silent the composer stays, so it still takes
        // a message; `composerNotice` below decides whether it goes now, waits for the hub, or does not go.
        guard header.canComposePrompt, visibleComposerBlock == nil, canSubmitModel else { return }
        let trimmed = draftText.trimmingCharacters(in: .whitespacesAndNewlines)
        let slash = SlashInput(trimmed)
        if let slash, handleInteractiveCommand(slash) { return }
        let inputID = UUIDv7.generate()
        var inputParts: [InputPart] = trimmed.isEmpty ? [] : [.text(trimmed)]
        var bubbleAttachments: [TimelineAttachment] = []
        for (index, item) in modelAttachments.enumerated() {
            switch item.state {
            case .uploading: return
            case .failed, .tooLarge: continue
            case .uploaded(let ref, let kind):
                switch kind {
                case .image:
                    inputParts.append(.image(InputPart.Image(ref: ref, mime: item.mime, name: item.name)))
                case .attachment:
                    inputParts.append(.attachment(InputPart.AttachmentPart(ref: ref, name: item.name, mime: item.mime)))
                }
                bubbleAttachments.append(
                    TimelineAttachment(
                        id: "\(inputID)-att-\(index)", ref: ref, name: item.name,
                        mime: item.mime, isImage: kind == .image, sizeBytes: item.sizeBytes))
            }
        }
        guard !inputParts.isEmpty else { return }

        let expectedRun = pendingModel == nil && awaitingModelUpdate == nil ? currentRunID : nil
        let request: Command
        // Only session/prompt applies a pending service switch, so keep the slash text in that prompt.
        if let slash, bubbleAttachments.isEmpty, header.capabilities.canUseCommands, pendingModel == nil {
            request = .sessionCommand(
                .init(
                    session: sessionID, inputID: inputID, name: slash.name,
                    args: slash.args, expectedRun: expectedRun))
        } else {
            request = .sessionPrompt(
                .init(
                    session: sessionID, inputID: inputID, parts: inputParts,
                    whenBusy: .queue, expectedRun: expectedRun))
        }

        let bubble = SendingMessageProjection(
            id: inputID, text: trimmed, attachments: bubbleAttachments,
            timestampISO: Timestamp(domainModel.now()).rawValue)
        let originalAttachments = attachments
        let originalText = draftText
        if pendingModel != nil, let choice = selectedModel {
            // The next prompt resumes the agent first. Keep the entire draft visible and read-only
            // until the hub confirms delivery or explicitly refuses the switch.
            switchingTo = choice
            await deliver(
                bubble, request: request, originalAttachments: originalAttachments, originalText: originalText)
            switchingTo = nil
            return
        }
        let held = HeldMessage(bubble: bubble, request: request, originalAttachments: originalAttachments)
        draftText = ""
        attachments = []
        if isSending || awaitingResend || localQueue.contains(where: \.deferred) {
            localQueue.append(held)
            queuedInputs.append(held.queueRow)
            return
        }
        switch composerNotice?.block {
        case nil:
            if header.isWorking || pendingCard != nil || !queuedInputs.isEmpty {
                var waiting = held
                waiting.deferred = false
                localQueue.append(waiting)
                queuedInputs.append(waiting.queueRow)
            } else if case .sessionPrompt = request {
                publish(bubble)
            }
            await deliver(
                bubble, request: request, originalAttachments: originalAttachments, originalText: originalText)
            await deliverHeldMessages()
        case .hubUnreachable:
            publish(bubble)
            heldMessages.append(held)
        case .deviceOffline(let machine):
            publish(bubble)
            // The hub does not queue for an offline device: the message did not go, and says why.
            markUnsent(
                bubble, retry: request,
                failure: SessionFailure(action: .send, reason: .deviceOffline(machine: machine)),
                originalAttachments: originalAttachments, confirmedLocalFailure: true)
        case .appOutdated, .hubOutdated:
            publish(bubble)
            markUnsent(
                bubble, retry: request, failure: SessionFailure(action: .send, reason: nil),
                originalAttachments: originalAttachments, confirmedLocalFailure: true)
        }
    }

    private func publish(_ bubble: SendingMessageProjection) {
        replaceLocalSending(bubble)
        latestSentInputID = bubble.id
    }

    public func canResend(_ message: SendingMessageProjection) -> Bool {
        guard header.canSendPrompt, !isSending, message.failure != nil else { return false }
        if message.retryRevision != nil { return header.capabilities.canResumeQueue }
        return unsent[message.id]?.retry != nil && header.queuePause != .awaitsResend
    }

    public func canDeleteUnsent(id: String) -> Bool {
        unsent[id] != nil && !isSending
    }

    /// A locally rejected prompt is replayed under its original ID. Once accepted, only a versioned
    /// resume can retry it. The bridge decides whether it is safe to write to the terminal.
    public func resendUnsent(id inputID: String) async {
        guard let original = sendingMessages.first(where: { $0.id == inputID }), canResend(original) else { return }
        onLocalSendCleared?(inputID)
        isSending = true
        await refreshFromClient()
        isSending = false
        guard let current = sendingMessages.first(where: { $0.id == inputID }),
            current.retryRevision == original.retryRevision, canResend(current)
        else {
            await deliverHeldMessages()
            return
        }
        if let rev = current.retryRevision {
            isSending = true
            failure = nil
            let params = InputResumeParams(session: sessionID, retry: .init(inputID: inputID, expectedRev: rev))
            do {
                try await client.callABPVoid(.inputResume(params))
            } catch {
                let problem = SessionFailure(action: .send, error: error, machine: header.deviceName)
                if case CoveCallError.rpc(let rpc) = error,
                    rpc.name == CoveErrorName.staleRequest.rawValue || rpc.name == InputErrorName.notEditable,
                    let cursor = await client.sessionCursor(for: sessionID)
                {
                    let params = SubscribeParams(session: sessionID, after: cursor)
                    _ = try? await client.callABP(.sessionSubscribe(params)) as SubscribeResult
                }
                await refreshFromClient()
                if let index = sendingMessages.firstIndex(where: { $0.id == inputID && $0.retryRevision == rev }) {
                    sendingMessages[index] = current.withFailure(problem)
                }
                isSending = false
                await deliverHeldMessages()
                return
            }
            await refreshFromClient()
            isSending = false
        } else if let request = unsent[inputID]?.retry {
            let retried = current.withFailure(nil)
            replaceLocalSending(retried)
            await deliver(retried, request: request, originalAttachments: unsent[inputID]?.originalAttachments ?? [])
        }
        await deliverHeldMessages()
    }

    /// Drops an unsent message; it was never delivered, so nothing goes to the hub.
    public func deleteUnsent(id inputID: String) {
        guard canDeleteUnsent(id: inputID) else { return }
        onLocalSendCleared?(inputID)
        unsent[inputID] = nil
        localSendingMessages.removeAll { $0.id == inputID }
        sendingMessages.removeAll { $0.id == inputID }
        if !awaitingResend && (!localQueue.isEmpty || !heldMessages.isEmpty) {
            Task { await deliverHeldMessages() }
        }
    }

    func deliver(
        _ bubble: SendingMessageProjection, request: Command, originalAttachments: [DraftAttachmentItem],
        originalText: String? = nil
    ) async {
        isSending = true
        failure = nil
        defer { isSending = false }
        let change = switchingTo
        let pending = pendingModel
        let target = change.map(composerConfig.modelLabel)
        do {
            let receipt = try await sendInput(request)
            onLocalSendCleared?(bubble.id)
            switches.merge(receipt.ext, inputID: bubble.id)
            if let change {
                draftText = ""
                attachments = []
                if pendingModel == pending {
                    awaitingModelUpdate = change
                    domainModel.updatePendingSwitch(nil, replacing: pending, session: sessionID)
                }
                switchingTo = nil
                if receipt.state != .queued { publish(bubble) }
            }
            if let failure = SessionFailure.delivery(receipt.state, agent: header.agentName, machine: header.deviceName)
            {
                // The hub accepted this ID. Never convert a receipt into a second local prompt.
                unsent[bubble.id] = nil
                localQueue.removeAll { $0.bubble.id == bubble.id }
                replaceLocalSending(bubble.withFailure(failure))
                await refreshFromClient()
                if change != nil { await observeSwitch(pendingModel) }
                return
            }
            unsent[bubble.id] = nil
            if case .sessionCommand = request {
                // Successful commands have their own timeline items, not a second local bubble.
                localSendingMessages.removeAll { $0.id == bubble.id }
                localQueue.removeAll { $0.bubble.id == bubble.id }
            } else if receipt.state == .queued {
                if !localQueue.contains(where: { $0.bubble.id == bubble.id })
                    && !queuedInputs.contains(where: { $0.id == bubble.id })
                {
                    localSendingMessages.removeAll { $0.id == bubble.id }
                    localQueue.append(HeldMessage(bubble: bubble, request: request, deferred: false))
                }
            } else {
                localQueue.removeAll { $0.bubble.id == bubble.id }
            }
            await refreshFromClient()
            if change != nil { await observeSwitch(pendingModel) }
        } catch {
            if case CoveCallError.rpc(let rpc) = error, rpc.matches(.serviceSwitchFailed) {
                await finishRefusedSwitch(
                    bubble, rpc: rpc, pending: pending, localTarget: target,
                    originalAttachments: originalAttachments, originalText: originalText)
                return
            }
            if let rpc = SessionFailure.rpcError(error), rpc.matches(.conflict), rpc.data?.reason == "topic_moving" {
                // The hub refused this input before delivery. Keep both it and any edits made in flight.
                if change == nil {
                    draftText = [originalText ?? bubble.text, draftText].filter { !$0.isEmpty }.joined(separator: "\n")
                    attachments = originalAttachments + attachments
                }
                unsent[bubble.id] = nil
                localQueue.removeAll { $0.bubble.id == bubble.id }
                queuedInputs.removeAll { $0.id == bubble.id }
                localSendingMessages.removeAll { $0.id == bubble.id }
                sendingMessages.removeAll { $0.id == bubble.id }
                sendFailures += 1
                failure = SessionFailure(action: .send, error: error, machine: header.deviceName)
                return
            }
            if change != nil {
                // A lost acknowledgement is not proof that the hub rolled back. Keep its input id
                // on the normal unsent bubble rather than allowing a fresh submission.
                draftText = ""
                attachments = []
            }
            markUnsent(
                bubble, retry: SessionFailure.finalRejection(error) ? nil : request,
                failure: SessionFailure(action: .send, error: error, machine: header.deviceName),
                originalAttachments: originalAttachments,
                confirmedLocalFailure: LocalSendNotice.isConfirmedLocalFailure(error: error))
        }
    }

    private func finishRefusedSwitch(
        _ bubble: SendingMessageProjection, rpc: CoveRPCError, pending: PendingSwitch?, localTarget: String?,
        originalAttachments: [DraftAttachmentItem], originalText: String?
    ) async {
        domainModel.updatePendingSwitch(nil, replacing: pending, session: sessionID)
        if localTarget == nil {
            // A different device may have selected the service while our prompt was in flight.
            let text = originalText ?? bubble.text
            draftText = [text, draftText].filter { !$0.isEmpty }.joined(separator: "\n")
            attachments = originalAttachments + attachments
        }
        unsent[bubble.id] = nil
        localQueue.removeAll { $0.bubble.id == bubble.id }
        localSendingMessages.removeAll { $0.id == bubble.id }
        switchingTo = nil
        sendFailures += 1
        switches.hadPending = pendingModel != nil
        if !switches.receipts.values.contains(where: { $0.inputID == bubble.id }) {
            switches.refusedInput = bubble.id
            let reason = (rpc.data?.reason ?? rpc.rawData?["reason"]?.stringValue).flatMap(
                ServiceSwitchReason.init(rawValue:))
            failure = SessionFailure(
                action: .changeSetting,
                reason: localTarget.map { .switchRefused(target: $0, previous: nil, cause: reason) }
                    ?? .serviceSwitchFailed,
                details: CoveErrorName.serviceSwitchFailed.rawValue)
        }
        if localTarget == nil { await refreshFromClient() }
        await refreshSwitchHistory()
    }

    /// Keep the original input and show the failure directly below it.
    func markUnsent(
        _ bubble: SendingMessageProjection, retry: Command?, failure: SessionFailure,
        originalAttachments: [DraftAttachmentItem] = [], confirmedLocalFailure: Bool = false
    ) {
        localQueue.removeAll { $0.bubble.id == bubble.id }
        queuedInputs.removeAll { $0.id == bubble.id }
        if !sendingMessages.contains(where: { $0.id == bubble.id }) { latestSentInputID = bubble.id }
        unsent[bubble.id] = UnsentInput(retry: retry, originalAttachments: originalAttachments)
        replaceLocalSending(bubble.withFailure(failure))
        sendFailures += 1
        if confirmedLocalFailure { onLocalSendFailed?(bubble.id, failure.sentence) }
    }

    func replaceLocalSending(_ bubble: SendingMessageProjection) {
        if let index = localSendingMessages.firstIndex(where: { $0.id == bubble.id }) {
            localSendingMessages[index] = bubble
        } else {
            localSendingMessages.append(bubble)
        }
        if let index = sendingMessages.firstIndex(where: { $0.id == bubble.id }) {
            sendingMessages[index] = bubble
        } else {
            sendingMessages.append(bubble)
        }
    }

    /// Sends a non-blocking reply or answer to an async agent message (`delivery == "async"`) without touching
    /// the main composer draft (`draftText`). Queues when the agent joins at a tool boundary, otherwise steers (falling back
    /// to `session/prompt`), tagged with `ext._cove_async.reply_to` for cross-client receipt deduplication.
    @discardableResult
    public func sendAsyncReply(to itemID: String, text: String) async -> Bool {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, header.canComposePrompt, visibleComposerBlock == nil else { return false }
        guard !submittingAsyncItems.contains(itemID), canAnswerAsync(itemID) else { return false }
        submittingAsyncItems.insert(itemID)
        asyncErrors[itemID] = nil
        defer { submittingAsyncItems.remove(itemID) }

        let inputID = nextAsyncInputID(for: itemID)
        let parts: [InputPart] = [.text(trimmed)]
        let ext = SessionProjector.asyncReplyExt(itemID: itemID)
        let promptCommand = Command.sessionPrompt(
            .init(session: sessionID, inputID: inputID, parts: parts, whenBusy: .queue, ext: ext))
        let steerCommand = Command.sessionSteer(
            .init(session: sessionID, inputID: inputID, parts: parts, ext: ext))

        do {
            let steer =
                header.isWorking && header.capabilities.canSteer && !header.capabilities.queueJoinsTurn
                && pendingCard == nil && header.queuePause == nil
            let receipt = try await sendInput(
                steer ? steerCommand : promptCommand, fallback: steer ? promptCommand : nil
            ) {
                self.canAnswerAsync(itemID) && self.nextAsyncInputID(for: itemID) == inputID
            }
            await refreshFromClient()
            return receiveAsyncReply(receipt, for: itemID)
        } catch {
            // An answer delivered elsewhere while waiting takes precedence over this earlier refusal.
            guard inputID == nextAsyncInputID(for: itemID), canAnswerAsync(itemID) else { return false }
            await refreshFromClient()
            if let receipt = Self.existingAsyncReceipt(error, id: inputID, target: itemID) {
                return receiveAsyncReply(receipt, for: itemID)
            }
            guard inputID == nextAsyncInputID(for: itemID), canAnswerAsync(itemID) else { return false }
            let reason = SessionFailure(action: .send, error: error, machine: header.deviceName)
            asyncErrors[itemID] =
                Self.isAsyncDeliveryUncertain(error)
                ? "unconfirmed" : (reason.reason == nil ? "failed" : reason.sentence)
            return false
        }
    }

    nonisolated static func isAsyncDeliveryUncertain(_ error: any Error) -> Bool {
        guard let error = error as? CoveCallError else { return false }
        switch error {
        case .timedOut, .disconnected, .decodingFailed: return true
        case .rpc(let rpc):
            return [
                "result_unknown", "idempotency_mismatch", "timed_out", "connection_lost", "bad_response",
                "delivery_timeout", "delivery_unknown", "delivery_unconfirmed",
            ].contains(rpc.name ?? "")
        default: return false
        }
    }

    nonisolated static func isSteerFallbackError(_ error: any Error) -> Bool {
        guard case CoveCallError.rpc(let rpc) = error, let name = rpc.name else { return false }
        return ["not_working", "capability_missing", "method_not_found"].contains(name)
    }

}
