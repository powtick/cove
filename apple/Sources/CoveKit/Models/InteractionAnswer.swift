import AgentBridgeKit
import Foundation

/// The decision on a card, independent of which page currently owns it.
public enum InteractionAnswer: Sendable {
    case choice(String?, allowPersist: Bool = false, reason: String? = nil)
    case question([QuestionAnswerDraft], dismissed: Bool = false)
    case form([String: FormFieldValue], declined: Bool = false)
    case retry
}

/// A retry replays the entire failed request including its key. A new decision gets a fresh key.
enum InteractionAnswerState: Sendable {
    case ready
    case submitting(RespondParams)
    case failed(RespondParams, SessionFailure)

    var isSubmitting: Bool {
        if case .submitting = self { return true }
        return false
    }

    var answerFailure: SessionFailure? {
        if case .failed(_, let error) = self { return error }
        return nil
    }

    mutating func reconcile(_ card: PendingInteractionCard?) {
        switch self {
        case .ready: return
        case .submitting(let request), .failed(let request, _):
            if card?.id != request.interaction || card?.occurrence != request.occurrence
                || card?.answerableByClient != true
            {
                self = .ready
            }
        }
    }

    mutating func begin(
        _ answer: InteractionAnswer, to card: PendingInteractionCard, current: PendingInteractionCard?,
        session: String, device: String, key: String
    ) -> RespondParams? {
        guard !isSubmitting, let current, current.id == card.id, current.occurrence == card.occurrence,
            current.answerableByClient, !current.isResolving
        else { return nil }
        var request = RespondParams(
            session: session, interaction: card.id, occurrence: card.occurrence,
            idempotencyKey: key, ext: ["_cove": .object(["device": .string(device), "via": .string("app")])])
        switch answer {
        case .retry:
            guard case .failed(let failed, _) = self else { return nil }
            request = failed
        case .choice(let option, let persist, let reason):
            guard option == nil || current.options.contains(where: { $0.id == option }) else { return nil }
            request.option = option
            request.reason = reason
            request.allowPersist = persist ? true : nil
        case .question(let drafts, let dismissed):
            let answered = drafts.filter { !$0.optionIDs.isEmpty || $0.text != nil }
            let skippedAll = drafts.count > 1 && drafts.count == current.questions.count && answered.isEmpty
            if dismissed || skippedAll {
                request.action = .decline
            } else {
                request.action = .accept
                // A skipped question is left out, as skipping it at the terminal does, where the agent allows it.
                request.answers = (current.skipsQuestions ? answered : drafts).map {
                    Answer(question: $0.questionID, options: $0.optionIDs.isEmpty ? nil : $0.optionIDs, text: $0.text)
                }
            }
        case .form(let values, let declined):
            request.action = declined ? .decline : .accept
            request.values = declined ? nil : Self.encode(values, for: current)
        }
        self = .submitting(request)
        return request
    }

    @discardableResult
    mutating func finish(_ request: RespondParams, error: (any Error)?, machine: String) -> Bool {
        guard case .submitting(let pending) = self, pending == request else { return false }
        if let error {
            self = .failed(request, SessionFailure(action: .answer, error: error, machine: machine))
        } else {
            self = .ready
        }
        return true
    }

    private static func encode(_ values: [String: FormFieldValue], for card: PendingInteractionCard) -> JSONObject {
        var encodedValues: JSONObject = [:]

        for field in card.fields {
            guard let value = values[field.id], FormValidation.isFilled(field, value: value) else {
                continue
            }
            switch (field.kind, value) {
            case (.boolean, .bool(let flag)):
                encodedValues[field.id] = .bool(flag)
            case (.multiChoice, .multiChoice(let list)):
                encodedValues[field.id] = .array(list.map(JSONValue.string))
            case (.integer, .text(let raw)):
                if let number = Int(raw.trimmingCharacters(in: .whitespacesAndNewlines)) {
                    encodedValues[field.id] = .number(Double(number))
                }
            case (.number, .text(let raw)):
                if let number = Double(raw.trimmingCharacters(in: .whitespacesAndNewlines)) {
                    encodedValues[field.id] = .number(number)
                }
            case (_, .text(let raw)):
                encodedValues[field.id] = .string(raw)
            default:
                break
            }
        }
        return encodedValues
    }
}
