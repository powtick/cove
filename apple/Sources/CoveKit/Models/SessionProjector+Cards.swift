import AgentBridgeKit
import Foundation

extension SessionProjector {
    internal static func projectCard(
        _ interaction: Interaction,
        worktreePath: String?,
        fallbackPlan: String?,
        capabilities: Capabilities? = nil
    ) -> PendingInteractionCard {
        let kind: PendingInteractionCard.Kind
        switch interaction.kind.normalized {
        case .permission: kind = .permission
        case .question: kind = .question
        case .planApproval: kind = .planApproval
        case .form: kind = .form
        default: kind = .dialog
        }

        let command =
            interaction.subject?.input?["command"]?.stringValue
            ?? interaction.subject?.summary
            ?? interaction.prompt
        let cwd = interaction.subject?.input?["cwd"]?.stringValue ?? worktreePath

        let options = interaction.options.map { option -> CardOption in
            let optKind: CardOption.Kind
            switch option.kind.normalized {
            case .allowOnce: optKind = .allowOnce
            case .allowAlways, .allowSession: optKind = .allowAlways
            case .deny, .denyAlways, .cancel: optKind = .deny
            default: optKind = .other
            }
            return CardOption(
                id: option.id,
                label: option.label,
                kind: optKind,
                description: option.description,
                persists: option.persists ?? false,
                requiresText: option.requiresText ?? false,
                nextMode: option.nextMode
            )
        }

        let questions = (interaction.questions ?? []).map { q -> CardQuestion in
            let mode: CardQuestion.Mode
            switch q.mode.normalized {
            case .single: mode = .single
            case .multi: mode = .multi
            default: mode = .text
            }
            let qOptions = (q.options ?? []).map { opt in
                CardQuestionOption(
                    id: opt.id,
                    label: opt.label,
                    description: opt.description,
                    recommended: opt.recommended ?? false
                )
            }
            return CardQuestion(
                id: q.id,
                header: q.header,
                text: q.text,
                mode: mode,
                options: qOptions,
                allowOther: q.allowOther ?? false,
                required: q.required ?? true,
                secret: q.secret ?? false,
                placeholder: q.placeholder
            )
        }

        let fields = (interaction.fields ?? []).map(projectFormField)

        return PendingInteractionCard(
            id: interaction.id,
            occurrence: interaction.occurrence,
            kind: kind,
            answerableByClient: interaction.answerable.contains(.client),
            isResolving: interaction.state == .resolving,
            title: interaction.title,
            prompt: interaction.prompt,
            command: kind == .permission ? command : nil,
            cwd: kind == .permission ? cwd : nil,
            options: options,
            questions: questions,
            fields: fields,
            planMarkdown: interaction.subject?.plan ?? fallbackPlan,
            skipsQuestions: capabilities?["interaction.question@1"]?["skip_questions"]?.boolValue == true
        )
    }

    internal static func projectFormField(_ field: FormField) -> FormFieldDescriptor {
        let kind: FormFieldDescriptor.Kind
        switch field.type.normalized {
        case .number: kind = .number
        case .integer: kind = .integer
        case .boolean: kind = .boolean
        case .choice: kind = .choice
        case .multiChoice: kind = .multiChoice
        default: kind = .string
        }
        let choices = (field.choices ?? []).map { choice in
            FormFieldDescriptor.Choice(value: choice.value, label: choice.label ?? choice.value)
        }
        let defaultValue: FormFieldValue
        switch kind {
        case .boolean:
            defaultValue = .bool(field.default?.boolValue ?? false)
        case .multiChoice:
            let arr = field.default?.arrayValue?.compactMap(\.stringValue) ?? []
            defaultValue = .multiChoice(arr)
        case .string, .number, .integer, .choice:
            if let str = field.default?.stringValue {
                defaultValue = .text(str)
            } else if let num = field.default?.intValue {
                defaultValue = .text(String(num))
            } else if let dbl = field.default?.doubleValue {
                defaultValue = .text(String(dbl))
            } else {
                defaultValue = .text("")
            }
        }
        return FormFieldDescriptor(
            id: field.id,
            label: field.label,
            description: field.description,
            kind: kind,
            required: field.required ?? false,
            choices: choices,
            defaultValue: defaultValue,
            min: field.min,
            max: field.max,
            secret: field.secret ?? false
        )
    }

    internal static func projectReceipt(
        _ interaction: Interaction,
        deviceNames: [String: String],
        sessionTitles: [String: String],
        agentName: String
    ) -> TimelineReceipt? {
        guard let resolution = interaction.resolution else { return nil }

        let source: TimelineReceipt.Source?
        if let cove = resolution.ext?["_cove"] {
            let by = cove["by"] ?? cove["from"] ?? cove
            if let sessionID = by["session"]?.stringValue {
                source = .peer(SessionPeer(sessionID, titles: sessionTitles))
            } else if let device = by["device"]?.stringValue {
                source = .named(deviceNames[device] ?? device)
            } else {
                source = nil
            }
        } else {
            switch resolution.by.route.normalized {
            case .terminal: source = .terminal
            case .timeout: source = .timeout
            // components §6: the agent decided on its own; the receipt names it (“Claude Code”).
            case .agent: source = agentName.isEmpty ? nil : .named(agentName)
            default: source = nil
            }
        }

        return TimelineReceipt(
            id: TimelineReceipt.identifier(request: interaction.id, occurrence: interaction.occurrence),
            interactionID: interaction.id,
            decision: receiptDecision(interaction, resolution),
            source: source,
            timestampISO: resolution.at.rawValue
        )
    }

    private static func receiptDecision(_ interaction: Interaction, _ resolution: Resolution)
        -> TimelineReceipt.Decision
    {
        let option = resolution.option.flatMap { id in interaction.options.first(where: { $0.id == id }) }
        let reason = resolution.reason.flatMap { $0.isEmpty ? nil : $0 }
        if interaction.kind.normalized == .dialog, let option, resolution.outcome.normalized != .cancelled {
            return .chose([option.label])
        }
        if interaction.kind.normalized == .planApproval, let option, resolution.outcome.normalized == .allowed {
            return .chose([option.label])
        }
        switch resolution.outcome.normalized {
        case .allowed:
            guard let option, option.kind.normalized != .allowOnce else { return .allowedOnce }
            return .chose([option.label])
        case .denied:
            if interaction.kind.normalized == .question { return .notAnswered }
            return .denied(reason: reason)
        case .answered:
            if interaction.kind.normalized == .form {
                return .filled(formTitle: interaction.title.isEmpty ? interaction.prompt : interaction.title)
            }
            if let option { return .chose([option.label]) }
            // Answers name options by id; the receipt shows what the person read.
            let questions = interaction.questions ?? []
            let answers = resolution.answers ?? []
            if interaction.kind.normalized == .question, let rows = answeredQuestions(questions, answers) {
                return .answeredQuestions(rows)
            }
            let chosen = answers.flatMap { answer in
                let options = questions.first(where: { $0.id == answer.question })?.options ?? []
                return (answer.options ?? []).map { id in options.first(where: { $0.id == id })?.label ?? id }
            }
            if !chosen.isEmpty { return .chose(chosen) }
            let text = answers.compactMap(\.text).filter { !$0.isEmpty }.joined(separator: "; ")
            return text.isEmpty ? .notAnswered : .answered(text)
        case .cancelled:
            if interaction.kind.normalized == .question, resolution.default != true, resolution.cancelReason == nil {
                return .notAnswered
            }
            guard let raw = resolution.cancelReason?.rawValue, let cause = InteractionCancelReason(rawValue: raw)
            else { return .cancelled }
            return .cancelledBecause(cause)
        default:
            return .cancelled
        }
    }

    /// Each question with what was answered, in the card's order; `nil` when nothing was answered at all.
    private static func answeredQuestions(_ questions: [Question], _ answers: [Answer]) -> [TimelineReceipt
        .QuestionAnswer]?
    {
        let rows = questions.map { question -> TimelineReceipt.QuestionAnswer in
            guard let answer = answers.first(where: { $0.question == question.id }) else {
                return .init(question: question.text, answer: nil)
            }
            let labels = (answer.options ?? []).map { id in
                question.options?.first(where: { $0.id == id })?.label ?? id
            }
            let text = answer.text.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.flatMap {
                $0.isEmpty ? nil : $0
            }
            let parts = labels + (text.map { [$0] } ?? [])
            guard !parts.isEmpty else { return .init(question: question.text, answer: nil) }
            // A secret answer is never written back into the conversation.
            return .init(
                question: question.text, answer: question.secret == true ? "••••" : parts.formatted(.list(type: .and)))
        }
        return rows.contains { $0.answer != nil } ? rows : nil
    }

    /// Whether a pending input is actively being delivered (or is the first prompt while a new session starts)
    /// and should appear directly in the conversation timeline instead of the composer queue strip.
    internal static func isInConversationSending(
        _ input: PendingInput,
        snapshot: SessionSnapshot?,
        turnsEmpty: Bool
    ) -> Bool {
        if input.state == .unknown || input.state == .failed { return true }
        if input.state == .sending { return !entersQueue(input, snapshot: snapshot) }
        if input.state == .queued,
            snapshot?.session.state.presence.normalized == .starting,
            turnsEmpty,
            snapshot?.session.queuePaused == nil
        {
            return true
        }
        return false
    }

    /// Written to the terminal under a turn that was already running: the agent puts it in its own queue, so it has
    /// its row there from the start. One the agent has taken out of that queue (`native`) is on its way into the turn.
    private static func entersQueue(_ input: PendingInput, snapshot: SessionSnapshot?) -> Bool {
        guard input.state == .sending, input.kind == .prompt, input.native != true, let snapshot,
            let sent = input.createdAt.date
        else { return false }
        return snapshot.turns.contains { $0.status == .running && ($0.startedAt.date ?? sent) < sent }
    }

    private static func retryRevision(for input: PendingInput, pause: QueuePaused?) -> Int? {
        guard let pause, pause.inputID == input.id else { return nil }
        switch pause.reason {
        case .sendFailed where input.state == .failed && input.retryable == true,
            .deliveryUnknown where input.state == .unknown:
            return input.rev
        default:
            return nil
        }
    }

    internal struct ConfirmedInputs {
        let itemIDs: Set<String>
        let inputIDs: Set<String>
    }

    /// Collects item IDs and confirmed input IDs from a snapshot in one pass, matching both `user_message.input_id`
    /// and `turn.input` for turns that already render a visible main-timeline user message.
    internal static func confirmedInputs(
        in snapshot: SessionSnapshot?,
        collectItemIDs: Bool = true,
        onUserMessage: (Item, String) -> Void = { _, _ in }
    ) -> ConfirmedInputs {
        guard let snapshot else { return ConfirmedInputs(itemIDs: [], inputIDs: []) }
        var itemIDs: Set<String> = []
        if collectItemIDs { itemIDs.reserveCapacity(snapshot.items.count) }
        var inputIDs: Set<String> = []
        var turnsWithUserMessage: Set<String> = []
        for item in snapshot.items {
            if collectItemIDs { itemIDs.insert(item.id) }
            guard case .userMessage(let msg) = item.body else { continue }
            if isVisibleMainTimelineItem(item) {
                turnsWithUserMessage.insert(item.turn)
            }
            if let inputID = msg.inputID {
                inputIDs.insert(inputID)
                onUserMessage(item, inputID)
            }
        }
        for turn in snapshot.turns where turnsWithUserMessage.contains(turn.id) {
            if let inputID = turn.input {
                inputIDs.insert(inputID)
            }
        }
        return ConfirmedInputs(itemIDs: itemIDs, inputIDs: inputIDs)
    }

    internal static func projectSendingMessages(
        snapshot: SessionSnapshot?,
        turnsEmpty: Bool,
        agentName: String,
        deviceName: String,
        localSending: [SendingMessageProjection] = []
    ) -> [SendingMessageProjection] {
        let confirmed = confirmedInputs(in: snapshot)

        var result: [SendingMessageProjection] = []
        var trackedInputIDs: Set<String> = []
        for input in snapshot?.inputs ?? [] {
            trackedInputIDs.insert(input.id)
            guard !input.isFinal, input.kind == .prompt else { continue }
            if snapshot?.session.archivedAt != nil && input.state != .sending { continue }
            guard isInConversationSending(input, snapshot: snapshot, turnsEmpty: turnsEmpty) else { continue }
            if let itemID = input.item, confirmed.itemIDs.contains(itemID) { continue }
            if confirmed.inputIDs.contains(input.id) { continue }
            result.append(
                SendingMessageProjection(
                    id: input.id,
                    text: EventDelivery(input.ext)?.preview
                        ?? letterText(extractText(from: input.parts), ext: input.ext),
                    attachments: extractTimelineAttachments(from: input.parts, inputID: input.id),
                    timestampISO: input.createdAt.rawValue,
                    retryRevision: retryRevision(for: input, pause: snapshot?.session.queuePaused),
                    failure: SessionFailure.delivery(
                        input.state, agent: agentName, machine: deviceName, error: input.error)
                )
            )
        }

        for local in localSending {
            guard !trackedInputIDs.contains(local.id), !confirmed.inputIDs.contains(local.id) else { continue }
            result.append(local)
        }
        return result
    }

    internal static func projectQueuedInputs(
        snapshot: SessionSnapshot?,
        canSteer: Bool,
        turnsEmpty: Bool
    ) -> [QueuedInputProjection] {
        var result: [QueuedInputProjection] = []
        let confirmed = confirmedInputs(in: snapshot, collectItemIDs: false).inputIDs
        let pending = (snapshot?.inputs ?? [])
            .filter {
                !$0.isFinal && ($0.kind == .prompt || $0.state == .queued)
                    && !($0.state == .sending && confirmed.contains($0.id))
            }
            // One still being written has no place yet and is the last.
            .sorted { ($0.position ?? .max) < ($1.position ?? .max) }
        let last = pending.last { $0.native == true && $0.state == .queued }?.id
        for input in pending {
            if isInConversationSending(input, snapshot: snapshot, turnsEmpty: turnsEmpty) {
                continue
            }
            result.append(
                QueuedInputProjection(
                    id: input.id,
                    text: EventDelivery(input.ext)?.preview
                        ?? letterText(extractText(from: input.parts), ext: input.ext),
                    attachmentCount: countAttachments(in: input.parts),
                    canSteer: canSteer && input.state == .queued && (input.native != true || input.id == last),
                    editable: input.state == .queued && (input.native != true || input.id == last),
                    input: input
                )
            )
        }
        return result
    }

    static func extractTimelineAttachments(from parts: [InputPart], inputID: String) -> [TimelineAttachment] {
        var list: [TimelineAttachment] = []
        for (idx, part) in parts.enumerated() {
            switch part {
            case .image(let img):
                list.append(
                    TimelineAttachment(
                        id: "\(inputID)-att-\(idx)",
                        ref: img.ref,
                        name: img.name ?? "image",
                        mime: img.mime,
                        isImage: true,
                        sizeBytes: nil
                    )
                )
            case .attachment(let att):
                list.append(
                    TimelineAttachment(
                        id: "\(inputID)-att-\(idx)",
                        ref: att.ref,
                        name: att.name.isEmpty ? "attachment" : att.name,
                        mime: att.mime,
                        isImage: false,
                        sizeBytes: nil
                    )
                )
            case .text, .file, .unknown:
                break
            }
        }
        return list
    }

    static func latestPlanText(for request: Interaction, in items: [Item], index: BackgroundIndex?) -> String? {
        guard request.kind.normalized == .planApproval, request.subject?.plan == nil else { return nil }
        let parent = request.subagent.flatMap { index?.launches[$0.id]?.id }
        // A missing launch in a paged timeline never makes an agent's approval belong to the main thread.
        guard request.subagent == nil || parent != nil else { return nil }
        for item in items.reversed() where item.parent == parent {
            if case .planDocument(let plan) = item.body {
                return plan.text
            }
        }
        return nil
    }

    static func extractText(from parts: [InputPart]) -> String {
        parts.compactMap { part in
            if case .text(let text) = part { return text }
            return nil
        }.joined(separator: "\n")
    }

    private static func countAttachments(in parts: [InputPart]) -> Int {
        parts.reduce(0) { count, part in
            switch part {
            case .image, .attachment: return count + 1
            case .text, .file, .unknown: return count
            }
        }
    }
}
