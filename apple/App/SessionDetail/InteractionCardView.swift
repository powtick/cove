import CoveKit
import SwiftUI

/// Unified interaction card shell for Question, Permission, Plan Approval, and Form (`components.md` §8, §9).
///
/// Neutral surface with hairline stroke — zero amber inside the card (amber belongs solely to the status dot).
struct InteractionCardView: View {
    let card: PendingInteractionCard
    let isInReader: Bool
    var composerFocused = false
    var layout: SessionCardLayout?
    var agent = ""
    var toggleSummary: (() -> Void)?
    var editingChanged: (Bool) -> Void = { _ in }
    @FocusState private var editing: Bool
    let isSubmitting: Bool
    /// An answer that did not get through (states.md §1): said on the card's last row; the card stays.
    var failure: SessionFailure?
    let onAnswer: (InteractionAnswer) -> Void
    let onReadPlan: () -> Void

    @State private var questionIndex = 0
    @State private var reachedIndex = 0
    @State private var selectedOptionsByQuestion: [String: [String]] = [:]
    @State private var customTextByQuestion: [String: String] = [:]
    @State private var persistConfirmationOption: CardOption?
    @State private var freeTextNote = ""
    @State private var formValues: [String: FormFieldValue] = [:]
    @State private var initializedCardID = ""

    var body: some View {
        Group {
            if layout?.summarizes == true, let toggleSummary {
                Button(action: toggleSummary) {
                    HStack(spacing: CoveTheme.Space.s1) {
                        Image(systemName: kindIconName)
                        Text(summary(agent, questionIndex: questionIndex)).lineLimit(1).frame(
                            maxWidth: .infinity, alignment: .leading)
                        Text("Expand").fixedSize()
                    }
                    .font(CoveTheme.Typography.subheadline)
                    .padding(.horizontal, CoveTheme.Space.s2)
                    .frame(minHeight: CoveTheme.Size.hit)
                }
                .buttonStyle(.coveSurface(CoveTheme.Radius.ask))
            } else {
                CappedCardColumn(cap: layout?.limit) { column }
            }
        }
        .onChange(of: editing) { _, focused in editingChanged(focused) }
        .errorMotion(failure != nil)
        // components §7: the card is its own `dock` box, `ask` radius, apart from the composer.
        .coveDock(cornerRadius: CoveTheme.Radius.ask)
        .disabled(isSubmitting)
        .onAppear(perform: syncCardStateIfNeeded)
        .onChange(of: card.id) { _, _ in syncCardStateIfNeeded() }
        .onChange(of: card.occurrence) { _, _ in
            initializedCardID = ""
            syncCardStateIfNeeded()
        }
    }

    @ViewBuilder private var column: some View {
        cardHeader
            .padding(.horizontal, CoveTheme.Space.s2)
            .padding(.top, CoveTheme.Space.cardTop)
            .padding(.bottom, CoveTheme.Space.s1)

        // As tall as what it holds; past the cap it scrolls inside (components §7, §8). A bare ScrollView, or
        // a `.frame(maxHeight:)`, would always take the whole cap and leave short cards with blank space.
        ViewThatFits(in: .vertical) {
            paddedCardBody
            ScrollView { paddedCardBody }
                .scrollDismissesKeyboard(.interactively)
        }
        .cardScrollingBody()

        if card.answerableByClient && (card.kind != .dialog || persistConfirmationOption != nil) {
            cardFooter
                .padding(.horizontal, CoveTheme.Space.s2)
                .padding(.top, CoveTheme.Space.s1)
                .padding(.bottom, CoveTheme.Space.cardBottom)
                .overlay(alignment: .top) {
                    Rectangle().fill(CoveTheme.Colors.hair).frame(height: CoveTheme.Size.hairline)
                }
        }

        if let failure {
            HStack(alignment: .firstTextBaseline, spacing: CoveTheme.Space.s1) {
                Image(systemName: "exclamationmark.circle.fill")
                    .foregroundStyle(CoveTheme.Colors.err)
                Text(failure.sentence)
                    .foregroundStyle(CoveTheme.Colors.text)
                    .fixedSize(horizontal: false, vertical: true)
                Button(action: { submit(.retry) }) {
                    Text("Retry").frame(minWidth: CoveTheme.Size.hit, minHeight: CoveTheme.Size.hit)
                }
                .buttonStyle(.cove)
            }
            .font(CoveTheme.Typography.subheadline)
            .padding(.horizontal, CoveTheme.Space.s2)
            .padding(.vertical, CoveTheme.Space.s1)
            // motion: Error appearing
            .transition(.opacity)
        }
    }
    private func submit(_ answer: InteractionAnswer) {
        guard !isSubmitting else { return }
        dismissSessionKeyboard()
        onAnswer(answer)
    }

    private func syncCardStateIfNeeded() {
        guard initializedCardID != card.id else { return }
        initializedCardID = card.id
        questionIndex = 0
        reachedIndex = 0
        selectedOptionsByQuestion = [:]
        customTextByQuestion = [:]
        persistConfirmationOption = nil
        freeTextNote = ""
        formValues = FormValidation.initialValues(for: card.fields)
    }

    private var cardHeader: some View {
        HStack(spacing: CoveTheme.Space.s1) {
            Image(systemName: kindIconName)
                .font(CoveTheme.Typography.footnote)
                .foregroundStyle(CoveTheme.Colors.text2)
            Text(kindTitle)
                .font(CoveTheme.Typography.footnoteMedium)
                .foregroundStyle(CoveTheme.Colors.text2)
            Spacer()
            if let toggleSummary {
                Button("Collapse", action: toggleSummary)
                    .buttonStyle(.coveTintedWords)
                    .font(CoveTheme.Typography.footnoteMedium)
                    .frame(minHeight: CoveTheme.Size.hit)
            }

            if card.answerableByClient && card.kind == .question {
                if card.questions.count > 1 {
                    Button {
                        questionIndex = max(0, questionIndex - 1)
                    } label: {
                        Image(systemName: "chevron.left")
                            .font(CoveTheme.Typography.footnote)
                            .foregroundStyle(CoveTheme.Colors.text2)
                            .coveIconFrame(CoveTheme.Size.send)
                    }
                    .buttonStyle(.coveCircle)
                    .disabled(questionIndex == 0)
                    .accessibilityLabel("Previous question")

                    Text(String(localized: "\(questionIndex + 1) of \(card.questions.count)"))
                        .font(CoveTheme.Typography.footnote)
                        .monospacedDigit()
                        .foregroundStyle(CoveTheme.Colors.text3)

                    Button {
                        questionIndex = min(reachedIndex, questionIndex + 1)
                    } label: {
                        Image(systemName: "chevron.right")
                            .font(CoveTheme.Typography.footnote)
                            .foregroundStyle(CoveTheme.Colors.text2)
                            .coveIconFrame(CoveTheme.Size.send)
                    }
                    .buttonStyle(.coveCircle)
                    .disabled(questionIndex >= reachedIndex)
                    .accessibilityLabel("Next question")
                }

                Button(action: dismissQuestions) {
                    Image(systemName: "xmark")
                        .font(CoveTheme.Typography.footnote)
                        .foregroundStyle(CoveTheme.Colors.text2)
                        .coveIconFrame(CoveTheme.Size.send)
                }
                .buttonStyle(.coveCircle)
                .accessibilityLabel("Don't answer")
            }

            if card.kind == .planApproval && !isInReader {
                Button("Read in full", action: onReadPlan)
                    .font(CoveTheme.Typography.footnoteMedium)
                    .foregroundStyle(CoveTheme.Colors.text)
                    .buttonStyle(.cove)
            }
        }
    }

    private var paddedCardBody: some View {
        Group {
            if let prompt = card.terminalPrompt {
                VStack(alignment: .leading, spacing: CoveTheme.Space.s1) {
                    Text(verbatim: prompt)
                        .font(CoveTheme.Typography.subheadlineSemibold)
                        .foregroundStyle(CoveTheme.Colors.text)
                        .textSelection(.enabled)
                    Text("Answer in the terminal on your computer")
                        .font(CoveTheme.Typography.subheadline)
                        .foregroundStyle(CoveTheme.Colors.text2)
                }
                .fixedSize(horizontal: false, vertical: true)
            } else {
                cardBody
            }
        }
        .padding(.horizontal, CoveTheme.Space.s2)
        .padding(.bottom, CoveTheme.Space.s1)
    }

    @ViewBuilder
    private var cardBody: some View {
        switch card.kind {
        case .dialog, .permission:
            VStack(alignment: .leading, spacing: CoveTheme.Space.s1) {
                if card.kind == .permission {
                    permissionDetails
                } else {
                    Text(verbatim: card.dialogHeading)
                        .font(CoveTheme.Typography.subheadlineSemibold)
                        .foregroundStyle(CoveTheme.Colors.text)
                        .textSelection(.enabled)
                    if !card.dialogBody.isEmpty {
                        Text(verbatim: card.dialogBody).textSelection(.enabled)
                    }
                }
                if let option = persistConfirmationOption {
                    Text(String(localized: "Write to config: \(option.label)"))
                        .foregroundStyle(CoveTheme.Colors.text)
                } else {
                    SessionChoiceRows(card: card, composerFocused: composerFocused) { option in
                        if option.persists {
                            persistConfirmationOption = option
                        } else {
                            submit(.choice(option.id))
                        }
                    }
                    .id(card.occurrence)
                }
            }
            .font(CoveTheme.Typography.subheadline)
            .foregroundStyle(CoveTheme.Colors.text2)
            .fixedSize(horizontal: false, vertical: true)
        case .question:
            questionBody
        case .planApproval:
            planBody
        case .form:
            FormCardFieldsView(
                title: card.title, fields: card.fields, values: $formValues, editingChanged: editingChanged)
        }
    }

    @ViewBuilder
    private var questionBody: some View {
        if card.questions.indices.contains(questionIndex) {
            let q = card.questions[questionIndex]
            let picked = selectedOptionsByQuestion[q.id] ?? []
            VStack(alignment: .leading, spacing: CoveTheme.Space.s1) {
                Text(q.text)
                    .font(CoveTheme.Typography.subheadlineSemibold)
                    .foregroundStyle(CoveTheme.Colors.text)

                if !q.options.isEmpty {
                    VStack(spacing: CoveTheme.Space.tight) {
                        ForEach(Array(q.options.enumerated()), id: \.element.id) { idx, opt in
                            CardNumberedRow(
                                number: idx + 1,
                                label: opt.label,
                                description: opt.description,
                                recommended: opt.recommended,
                                selected: picked.contains(opt.id)
                            ) {
                                handleQuestionOptionTap(question: q, optionID: opt.id)
                            }
                        }
                    }
                }
            }
        }
    }

    private var planBody: some View {
        VStack(alignment: .leading, spacing: CoveTheme.Space.s1) {
            Text(card.title.isEmpty ? String(localized: "Plan") : card.title)
                .font(CoveTheme.Typography.subheadlineSemibold)
                .foregroundStyle(CoveTheme.Colors.text)

            VStack(spacing: CoveTheme.Space.tight) {
                ForEach(Array(card.options.enumerated()), id: \.element.id) { idx, option in
                    CardNumberedRow(
                        number: idx + 1,
                        label: option.label,
                        description: option.description,
                        recommended: false,
                        selected: false
                    ) {
                        submit(.choice(option.id))
                    }
                }
            }
        }
    }

    @ViewBuilder
    private var cardFooter: some View {
        switch card.kind {
        case .dialog, .permission:
            if let confirm = persistConfirmationOption {
                SessionPersistenceButtons(
                    cancel: { persistConfirmationOption = nil },
                    confirm: {
                        persistConfirmationOption = nil
                        submit(.choice(confirm.id, allowPersist: true))
                    })
            } else if card.kind == .permission {
                freeTextFooter(hint: "Or tell it what to do instead") {
                    let note = freeTextNote.trimmingCharacters(in: .whitespacesAndNewlines)
                    guard !note.isEmpty else { return }
                    let denyID = card.options.first(where: { $0.kind == .deny })?.id
                    freeTextNote = ""
                    submit(.choice(denyID, reason: note))
                }
            }

        case .planApproval:
            freeTextFooter(hint: "Request changes") {
                let note = freeTextNote.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !note.isEmpty else { return }
                let reviseID = card.options.first(where: { $0.kind == .deny || $0.requiresText })?.id
                freeTextNote = ""
                submit(.choice(reviseID, reason: note))
            }

        case .question:
            questionFooter

        case .form:
            HStack(spacing: CoveTheme.Space.buttonGap) {
                Spacer()
                secondaryButton("Deny") { submit(.form([:], declined: true)) }
                primaryButton("Submit", disabled: !FormValidation.canSubmit(fields: card.fields, values: formValues)) {
                    submit(.form(formValues))
                }
            }
        }
    }

    @ViewBuilder
    private var questionFooter: some View {
        if card.questions.indices.contains(questionIndex) {
            let q = card.questions[questionIndex]
            let isLast = questionIndex == card.questions.count - 1
            let textBinding = Binding<String>(
                get: { customTextByQuestion[q.id] ?? "" },
                set: { customTextByQuestion[q.id] = $0 }
            )
            let hasAnswer =
                !(selectedOptionsByQuestion[q.id]?.isEmpty ?? true)
                || !(customTextByQuestion[q.id]?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)

            HStack(spacing: CoveTheme.Space.s1) {
                if q.allowOther || q.options.isEmpty {
                    Image(systemName: "pencil")
                        .font(CoveTheme.Typography.footnote)
                        .foregroundStyle(CoveTheme.Colors.text3)
                    Group {
                        if q.secret {
                            // design-lint: allow H13 card free-text exception
                            SecureField("Or write your own reply", text: textBinding)
                        } else {
                            // design-lint: allow H13 card free-text exception
                            TextField("Or write your own reply", text: textBinding)
                        }
                    }
                    .font(CoveTheme.Typography.subheadline)
                    .foregroundStyle(CoveTheme.Colors.text)
                    .focused($editing)
                    .submitLabel(.send)
                    .onSubmit {
                        if hasAnswer { advanceOrSubmitQuestion() }
                    }
                } else {
                    Spacer()
                }

                // On one of several questions, Skip leaves it out; offered only where the agent takes that.
                if card.questions.count == 1 || card.skipsQuestions {
                    secondaryButton("Skip") {
                        if card.questions.count == 1 {
                            dismissQuestions()
                            return
                        }
                        selectedOptionsByQuestion[q.id] = []
                        customTextByQuestion[q.id] = ""
                        advanceOrSubmitQuestion()
                    }
                }

                let directSingle = card.questions.count == 1 && q.mode == .single && !q.options.isEmpty && !q.allowOther
                if !directSingle {
                    primaryButton(isLast ? "Submit" : "Next", disabled: !hasAnswer) {
                        advanceOrSubmitQuestion()
                    }
                }
            }
        }
    }

    private func freeTextFooter(hint: LocalizedStringKey, onSend: @escaping () -> Void) -> some View {
        let canSend = !freeTextNote.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        return HStack(spacing: CoveTheme.Space.s1) {
            Image(systemName: "pencil")
                .font(CoveTheme.Typography.footnote)
                .foregroundStyle(CoveTheme.Colors.text3)
            TextField(hint, text: $freeTextNote)  // design-lint: allow H13 card free-text exception
                .focused($editing)
                .font(CoveTheme.Typography.subheadline)
                .foregroundStyle(CoveTheme.Colors.text)
                .submitLabel(.send)
                .onSubmit {
                    if canSend { onSend() }
                }
            Button(action: onSend) {
                Image(systemName: "arrow.up")
                    .font(CoveTheme.Typography.footnoteMedium)
                    .foregroundStyle(canSend ? CoveTheme.Colors.onAccent : CoveTheme.Colors.text3)
                    .coveIconFrame(CoveTheme.Size.send)
                    .background(canSend ? CoveTheme.Colors.accent : CoveTheme.Colors.fill2, in: Circle())
            }
            .buttonStyle(.coveCircle)
            .disabled(!canSend)
            .accessibilityLabel("Send")
        }
    }

    private func handleQuestionOptionTap(question: CardQuestion, optionID: String) {
        if question.mode == .multi {
            var current = selectedOptionsByQuestion[question.id] ?? []
            if let idx = current.firstIndex(of: optionID) {
                current.remove(at: idx)
            } else {
                current.append(optionID)
            }
            selectedOptionsByQuestion[question.id] = current
        } else {
            selectedOptionsByQuestion[question.id] = [optionID]
            advanceOrSubmitQuestion()
        }
    }

    private func dismissQuestions() {
        submit(.question([], dismissed: true))
    }

    private func advanceOrSubmitQuestion() {
        if questionIndex + 1 < card.questions.count {
            questionIndex += 1
            reachedIndex = max(reachedIndex, questionIndex)
        } else {
            let drafts = card.questions.map { q -> QuestionAnswerDraft in
                let rawText = customTextByQuestion[q.id]?.trimmingCharacters(in: .whitespacesAndNewlines)
                return QuestionAnswerDraft(
                    questionID: q.id,
                    optionIDs: selectedOptionsByQuestion[q.id] ?? [],
                    text: (rawText?.isEmpty == false) ? rawText : nil
                )
            }
            submit(.question(drafts))
        }
    }
}
