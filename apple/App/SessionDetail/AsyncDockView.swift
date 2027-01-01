import CoveKit
import SwiftUI

private func answerFailure(_ error: String) -> String {
    switch error {
    case "unconfirmed": String(localized: "Delivery unconfirmed")
    case "failed": String(localized: "Couldn't send answer")
    default: error
    }
}

/// Non-blocking async reply & question dock above the composer (`delivery == "async"`).
/// - Blocking interaction cards always take priority; selections and custom text stay preserved in `model`.
/// - Never touches `model.draftText` or disables the normal composer.
struct AsyncDockView: View {
    @Bindable var model: SessionDetailModel
    let hasBlockingCard: Bool

    var body: some View {
        if !hasBlockingCard, model.visibleComposerBlock == nil, model.header.canComposePrompt {
            if let target = model.asyncReplyTarget {
                AsyncReplyCardView(model: model, target: target)
            } else if let question = model.activeAsyncQuestion, !question.questions.isEmpty {
                AsyncQuestionCardView(model: model, message: question)
            }
        }
    }
}

private struct AsyncReplyCardView: View {
    @Bindable var model: SessionDetailModel
    let target: TimelineAsyncMessage

    private var draftBinding: Binding<String> {
        Binding(
            get: { model.asyncReplyDrafts[target.itemID] ?? "" },
            set: {
                model.asyncReplyDrafts[target.itemID] = $0
                model.clearAsyncError(for: target.itemID)
            }
        )
    }

    private var isSubmitting: Bool { model.submittingAsyncItems.contains(target.itemID) }
    private var canSend: Bool {
        !(model.asyncReplyDrafts[target.itemID] ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && !isSubmitting
    }

    var body: some View {
        VStack(alignment: .leading, spacing: CoveTheme.Space.s1) {
            HStack(spacing: CoveTheme.Space.tight) {
                Image(systemName: "arrowshape.turn.up.left")
                    .font(CoveTheme.Typography.footnote)
                    .foregroundStyle(CoveTheme.Colors.text2)
                Text(String(localized: "Reply to \(model.header.agentName)"))
                    .font(CoveTheme.Typography.footnoteMedium)
                    .foregroundStyle(CoveTheme.Colors.text2)
                    .lineLimit(1)
                Spacer(minLength: CoveTheme.Space.tight)
                Button {
                    model.closeAsyncReply()
                } label: {
                    Image(systemName: "xmark")
                        .font(CoveTheme.Typography.footnote)
                        .foregroundStyle(CoveTheme.Colors.text3)
                        .frame(minWidth: CoveTheme.Size.hit, minHeight: CoveTheme.Size.hit)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.cove)
                .accessibilityLabel("Close")
            }

            Text(target.text)
                .font(CoveTheme.Typography.footnote)
                .foregroundStyle(CoveTheme.Colors.text2)
                .lineLimit(2)

            if let error = model.asyncErrors[target.itemID] {
                Text(answerFailure(error))
                    .font(CoveTheme.Typography.footnote)
                    .foregroundStyle(CoveTheme.Colors.err)
            }

            Divider().overlay(CoveTheme.Colors.hair)

            HStack(spacing: CoveTheme.Space.s1) {
                // design-lint: allow H13 (non-blocking async reply field, states.md §4)
                TextField("Write a reply", text: draftBinding, axis: .vertical)
                    .disabled(isSubmitting)
                    .font(CoveTheme.Typography.subheadline)
                    .foregroundStyle(CoveTheme.Colors.text)
                    .lineLimit(1...4)
                    .submitLabel(.send)
                    .onSubmit(submit)
                Button(action: submit) {
                    Text(isSubmitting ? String(localized: "Sending answer") : String(localized: "Send"))
                        .font(CoveTheme.Typography.subheadlineMedium)
                        .foregroundStyle(CoveTheme.Colors.onAccent)
                        .padding(.horizontal, CoveTheme.Space.s2)
                        .frame(minHeight: CoveTheme.Size.hit)
                        .background(CoveTheme.Colors.accent, in: Capsule())
                        .opacity(canSend ? 1 : CoveTheme.Opacity.disabled)
                }
                .buttonStyle(.covePill)
                .disabled(!canSend)
            }
        }
        .padding(.horizontal, CoveTheme.Space.s2)
        .padding(.vertical, CoveTheme.Space.s1)
        .coveDock(cornerRadius: CoveTheme.Radius.card)
    }

    private func submit() {
        guard canSend else { return }
        let text = model.asyncReplyDrafts[target.itemID] ?? ""
        Task { _ = await model.sendAsyncReply(to: target.itemID, text: text) }
    }
}

private struct AsyncQuestionCardView: View {
    @Bindable var model: SessionDetailModel
    let message: TimelineAsyncMessage

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var questions: [TimelineAsyncQuestion] { message.questions }

    private var draft: AsyncQuestionDraft {
        let raw =
            model.asyncQuestionDrafts[message.itemID]
            ?? AsyncQuestionDraft(
                index: 0, folded: false, answers: Array(repeating: AsyncAnswerDraft(), count: questions.count))
        if raw.answers.count == questions.count { return raw }
        let padded = (0..<questions.count).map { $0 < raw.answers.count ? raw.answers[$0] : AsyncAnswerDraft() }
        return AsyncQuestionDraft(
            index: min(raw.index, max(0, questions.count - 1)), folded: raw.folded, answers: padded)
    }

    private func mutate(_ change: (inout AsyncQuestionDraft) -> Void) {
        var next = draft
        change(&next)
        model.asyncQuestionDrafts[message.itemID] = next
        model.clearAsyncError(for: message.itemID)
    }

    private var index: Int { min(draft.index, max(0, questions.count - 1)) }
    private var currentQuestion: TimelineAsyncQuestion { questions[index] }
    private var currentAnswer: AsyncAnswerDraft { draft.answers[index] }
    private var isSubmitting: Bool { model.submittingAsyncItems.contains(message.itemID) }
    private var formattedAnswer: String {
        SessionProjector.formatAsyncAnswer(questions: questions, answers: draft.answers)
    }
    private var canSubmit: Bool { !formattedAnswer.isEmpty && !isSubmitting }
    private var several: Bool { questions.count > 1 }
    private var isLast: Bool { index == questions.count - 1 }

    private var customTextBinding: Binding<String> {
        Binding(
            get: { currentAnswer.text },
            set: { value in mutate { $0.answers[index].text = value } }
        )
    }

    var body: some View {
        if draft.folded {
            Button {
                // motion: Bottom area growing and shrinking
                withAnimation(reduceMotion ? nil : .smooth(duration: CoveTheme.Motion.fast)) {
                    mutate { $0.folded = false }
                }
            } label: {
                HStack(spacing: CoveTheme.Space.s1) {
                    Image(systemName: "questionmark.circle")
                        .font(CoveTheme.Typography.subheadline)
                        .foregroundStyle(CoveTheme.Colors.text2)
                    Text(currentQuestion.title)
                        .font(CoveTheme.Typography.subheadlineMedium)
                        .foregroundStyle(CoveTheme.Colors.text)
                        .lineLimit(1)
                    Spacer(minLength: CoveTheme.Space.tight)
                    if several {
                        Text(String(localized: "\(index + 1) of \(questions.count)"))
                            .font(CoveTheme.Typography.footnote)
                            .monospacedDigit()
                            .foregroundStyle(CoveTheme.Colors.text3)
                    }
                    Image(systemName: "chevron.up")
                        .font(CoveTheme.Typography.footnote)
                        .foregroundStyle(CoveTheme.Colors.text3)
                }
                .padding(.horizontal, CoveTheme.Space.s2)
                .frame(maxWidth: .infinity, minHeight: CoveTheme.Size.hit, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.cove)
            .coveDock(cornerRadius: CoveTheme.Radius.card)
        } else {
            expandedCard
        }
    }

    private var expandedCard: some View {
        VStack(alignment: .leading, spacing: CoveTheme.Space.s1) {
            HStack(spacing: CoveTheme.Space.tight) {
                Image(systemName: "questionmark.circle")
                    .font(CoveTheme.Typography.footnote)
                    .foregroundStyle(CoveTheme.Colors.text2)
                Text("Question · Answer anytime")
                    .font(CoveTheme.Typography.footnoteMedium)
                    .foregroundStyle(CoveTheme.Colors.text2)
                    .lineLimit(1)
                Spacer(minLength: CoveTheme.Space.tight)
                if several {
                    Button {
                        mutate { $0.index = max(0, index - 1) }
                    } label: {
                        Image(systemName: "chevron.left")
                            .frame(minWidth: CoveTheme.Size.hit, minHeight: CoveTheme.Size.hit)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.cove)
                    .disabled(index == 0)
                    .accessibilityLabel("Previous")

                    Text(String(localized: "\(index + 1) of \(questions.count)"))
                        .font(CoveTheme.Typography.footnote)
                        .monospacedDigit()
                        .foregroundStyle(CoveTheme.Colors.text3)

                    Button {
                        mutate { $0.index = min(questions.count - 1, index + 1) }
                    } label: {
                        Image(systemName: "chevron.right")
                            .frame(minWidth: CoveTheme.Size.hit, minHeight: CoveTheme.Size.hit)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.cove)
                    .disabled(isLast)
                    .accessibilityLabel("Next")
                }
                Button {
                    model.dismissAsyncQuestion(message.itemID)
                } label: {
                    Image(systemName: "xmark")
                        .font(CoveTheme.Typography.footnote)
                        .foregroundStyle(CoveTheme.Colors.text3)
                        .frame(minWidth: CoveTheme.Size.hit, minHeight: CoveTheme.Size.hit)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.cove)
                .accessibilityLabel("Skip")
            }

            Text(currentQuestion.title)
                .font(CoveTheme.Typography.subheadlineSemibold)
                .foregroundStyle(CoveTheme.Colors.text)
                .fixedSize(horizontal: false, vertical: true)

            if !currentQuestion.options.isEmpty {
                VStack(alignment: .leading, spacing: CoveTheme.Space.tight) {
                    ForEach(Array(currentQuestion.options.enumerated()), id: \.offset) { optIndex, option in
                        let picked = currentAnswer.selected == optIndex
                        Button {
                            mutate {
                                $0.answers[index].selected = picked ? nil : optIndex
                            }
                        } label: {
                            HStack(spacing: CoveTheme.Space.s1) {
                                Text("\(optIndex + 1)")
                                    .font(CoveTheme.Typography.footnoteMedium)
                                    .monospacedDigit()
                                    .foregroundStyle(picked ? CoveTheme.Colors.onAccent : CoveTheme.Colors.text2)
                                    .frame(width: CoveTheme.Size.icon, height: CoveTheme.Size.icon)
                                    .background(
                                        picked ? CoveTheme.Colors.accent : CoveTheme.Colors.fill2,
                                        in: RoundedRectangle(cornerRadius: CoveTheme.Radius.index)
                                    )
                                Text(option)
                                    .font(CoveTheme.Typography.subheadline)
                                    .foregroundStyle(CoveTheme.Colors.text)
                                    .fixedSize(horizontal: false, vertical: true)
                                Spacer(minLength: CoveTheme.Space.tight)
                                if picked {
                                    Image(systemName: "checkmark")
                                        .font(CoveTheme.Typography.footnote)
                                        .foregroundStyle(CoveTheme.Colors.text)
                                }
                            }
                            .padding(.horizontal, CoveTheme.Space.s1)
                            .frame(maxWidth: .infinity, minHeight: CoveTheme.Size.hit, alignment: .leading)
                            .background(
                                picked ? CoveTheme.Colors.sel : Color.clear,
                                in: RoundedRectangle(cornerRadius: CoveTheme.Radius.row)
                            )
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.cove)
                        .disabled(isSubmitting)
                        .accessibilityAddTraits(picked ? .isSelected : [])
                    }
                }
            }

            if let error = model.asyncErrors[message.itemID] {
                Text(answerFailure(error))
                    .font(CoveTheme.Typography.footnote)
                    .foregroundStyle(CoveTheme.Colors.err)
            }

            HStack(spacing: CoveTheme.Space.s1) {
                // design-lint: allow H13 (non-blocking async question custom field, states.md §4)
                TextField("Or write your own", text: customTextBinding, axis: .vertical)
                    .disabled(isSubmitting)
                    .font(CoveTheme.Typography.subheadline)
                    .foregroundStyle(CoveTheme.Colors.text)
                    .lineLimit(1...3)

                Button {
                    // motion: Bottom area growing and shrinking
                    withAnimation(reduceMotion ? nil : .smooth(duration: CoveTheme.Motion.quick)) {
                        if model.usesQuestionInbox {
                            model.dismissAsyncQuestion(message.itemID, later: true)
                        } else {
                            mutate { $0.folded = true }
                        }
                    }
                } label: {
                    Text("Later")
                        .font(CoveTheme.Typography.subheadlineMedium)
                        .foregroundStyle(CoveTheme.Colors.text)
                        .padding(.horizontal, CoveTheme.Space.s1Half)
                        .frame(minHeight: CoveTheme.Size.hit)
                        .background(CoveTheme.Colors.fill2, in: Capsule())
                }
                .buttonStyle(.covePill)

                if several && !isLast && !canSubmit && !isSubmitting {
                    Button {
                        mutate { $0.index = index + 1 }
                    } label: {
                        Text("Next")
                            .font(CoveTheme.Typography.subheadlineMedium)
                            .foregroundStyle(CoveTheme.Colors.text)
                            .padding(.horizontal, CoveTheme.Space.s1Half)
                            .frame(minHeight: CoveTheme.Size.hit)
                            .background(CoveTheme.Colors.fill2, in: Capsule())
                    }
                    .buttonStyle(.covePill)
                } else {
                    Button(action: submit) {
                        Text(isSubmitting ? String(localized: "Sending answer") : String(localized: "Answer"))
                            .font(CoveTheme.Typography.subheadlineMedium)
                            .foregroundStyle(CoveTheme.Colors.onAccent)
                            .padding(.horizontal, CoveTheme.Space.s2)
                            .frame(minHeight: CoveTheme.Size.hit)
                            .background(CoveTheme.Colors.accent, in: Capsule())
                            .opacity(canSubmit ? 1 : CoveTheme.Opacity.disabled)
                    }
                    .buttonStyle(.covePill)
                    .disabled(!canSubmit)
                }
            }
        }
        .padding(.horizontal, CoveTheme.Space.s2)
        .padding(.vertical, CoveTheme.Space.s1)
        .coveDock(cornerRadius: CoveTheme.Radius.card)
    }

    private func submit() {
        guard canSubmit else { return }
        let answer = formattedAnswer
        Task { _ = await model.sendAsyncReply(to: message.itemID, text: answer) }
    }
}
