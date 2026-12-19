import AgentBridgeKit
import Foundation
import Testing

@testable import CoveKit

/// components §6“Receipts”: the receipt says what was decided in the words the person read, and where it came from.
@Suite("Receipt projection")
struct ReceiptProjectionTests {
    private let at = Timestamp(rawValue: "2026-12-11T06:38:00.000Z")

    private func receipt(
        kind: InteractionKind,
        title: String = "",
        options: [InteractionOption] = [],
        questions: [Question]? = nil,
        resolution: Resolution
    ) -> TimelineReceipt? {
        let interaction = Interaction(
            id: "int-1", occurrence: "occ-1", rev: 1, turn: "t-1", kind: kind, title: title, prompt: "",
            options: options, questions: questions, state: .resolved, answerable: [.client], resolution: resolution,
            createdAt: at, source: ItemSource(decoder: "test", decoderVersion: "1", channel: "native"))
        return SessionProjector.projectReceipt(
            interaction, deviceNames: [:], sessionTitles: [:], agentName: "Claude Code")
    }

    @Test func dialogPreservesNativeChoicesAndRequiresExplicitConsent() {
        let options = [
            InteractionOption(id: "all", label: "Trust all and continue", kind: .allowAlways, persists: true),
            InteractionOption(id: "review", label: "Review hooks", kind: .deny),
        ]
        let interaction = Interaction(
            id: "dialog", occurrence: "o1", rev: 1, turn: "t1", kind: .dialog, title: "",
            prompt: "Hooks need review\nReview the files", options: options, state: .pending, answerable: [.client],
            createdAt: at, source: ItemSource(decoder: "test", decoderVersion: "1", channel: "native"))
        let card = SessionProjector.projectCard(interaction, worktreePath: "/work", fallbackPlan: nil)
        #expect(card.kind == .dialog && card.command == nil && card.cwd == nil)
        #expect(card.dialogHeading == "Hooks need review")
        #expect(card.dialogBody == "Review the files")
        #expect(card.options.map(\.persists) == [true, false])
        #expect(card.options.map(\.label) == options.map(\.label))
        #expect(card.initialChoice?.id == "all")
        #expect(card.choice(forDigit: "1")?.persists == true)
        #expect(card.choice(forDigit: "2")?.id == "review")
        for key in ["", "0", "3", "01", "a"] {
            #expect(card.choice(forDigit: key) == nil)
        }
        var terminal = interaction
        terminal.answerable = [.terminal]
        let terminalCard = SessionProjector.projectCard(terminal, worktreePath: "/work", fallbackPlan: nil)
        #expect(terminalCard.choice(forDigit: "1") == nil)
        #expect(terminalCard.initialChoice == nil)
        let chosen = receipt(
            kind: .dialog, options: options,
            resolution: Resolution(outcome: .denied, option: "review", by: .init(route: .terminal), at: at))
        #expect(chosen?.decision == .chose(["Review hooks"]))
    }

    @Test func permissionFocusUsesAllowOnceWithoutChangingNumberedOrder() {
        let command = String(repeating: "long path ", count: 50)
        var interaction = Interaction(
            id: "permission", occurrence: "o1", rev: 1, turn: "t1", kind: .permission, title: "",
            prompt: command, options: Array(permissionOptions.reversed()), state: .pending, answerable: [.client],
            createdAt: at, source: ItemSource(decoder: "test", decoderVersion: "1", channel: "native"))
        let card = SessionProjector.projectCard(interaction, worktreePath: "/work", fallbackPlan: nil)
        #expect(card.command == command)
        #expect(card.initialChoice?.id == "allow")
        #expect(card.choice(forDigit: "1")?.kind == .deny)
        #expect(card.choice(forDigit: "2")?.id == "session")
        interaction.state = .resolving
        let busy = SessionProjector.projectCard(interaction, worktreePath: "/work", fallbackPlan: nil)
        #expect(busy.initialChoice == nil)
        #expect(busy.choice(forDigit: "1") == nil)
    }

    @Test func terminalOnlyCardKeepsThePromptAndDoesNotRepeatTheCommand() {
        var interaction = Interaction(
            id: "terminal", occurrence: "o1", rev: 1, turn: "t1", kind: .permission, title: "Review",
            prompt: "Check the account", options: [], state: .pending, answerable: [.terminal],
            createdAt: at, source: ItemSource(decoder: "test", decoderVersion: "1", channel: "native"))
        let terminal = SessionProjector.projectCard(interaction, worktreePath: nil, fallbackPlan: nil)
        #expect(terminal.terminalPrompt == "Review\nCheck the account")
        interaction.answerable = [.client, .terminal]
        #expect(SessionProjector.projectCard(interaction, worktreePath: nil, fallbackPlan: nil).terminalPrompt == nil)
    }

    private let permissionOptions = [
        InteractionOption(id: "allow", label: "Allow once", kind: .allowOnce),
        InteractionOption(id: "session", label: "Allow psql for this session", kind: .allowSession),
        InteractionOption(id: "deny", label: "Deny", kind: .deny),
    ]

    @Test func aQuestionSetListsEachQuestionWithItsAnswerAndSkippedOnesAsNotAnswered() {
        let questions = [
            Question(
                id: "q1", text: "Which season?", mode: .single,
                options: [.init(id: "summer", label: "Summer"), .init(id: "winter", label: "Winter")]),
            Question(
                id: "q2", text: "Which fruits?", mode: .multi,
                options: [.init(id: "apple", label: "Apple"), .init(id: "plum", label: "Plum")]),
            Question(id: "q3", text: "Anything else?", mode: .text),
            Question(id: "q4", text: "Your token?", mode: .text, secret: true),
        ]
        let answered = receipt(
            kind: .question, questions: questions,
            resolution: Resolution(
                outcome: .answered,
                answers: [
                    Answer(question: "q2", options: ["apple", "plum"]), Answer(question: "q3", text: "Keep it short"),
                    Answer(question: "q4", text: "s3cr3t"),
                ],
                by: .init(route: .client), at: at))
        #expect(
            answered?.decision
                == .answeredQuestions([
                    .init(question: "Which season?", answer: nil),
                    .init(question: "Which fruits?", answer: ["Apple", "Plum"].formatted(.list(type: .and))),
                    .init(question: "Anything else?", answer: "Keep it short"),
                    .init(question: "Your token?", answer: "••••"),
                ]))
    }

    @Test func aQuestionShowsTheLabelsChosenNotTheirIDs() {
        let questions = [
            Question(
                id: "q1", text: "Which file?", mode: .single,
                options: [.init(id: "calc_py", label: "calc.py"), .init(id: "readme", label: "README.md")]),
            Question(
                id: "q2", text: "Same ids, other words?", mode: .single, options: [.init(id: "calc_py", label: "B")]),
        ]
        let answered = receipt(
            kind: .question, questions: questions,
            resolution: Resolution(
                outcome: .answered,
                answers: [Answer(question: "q1", options: ["calc_py"]), Answer(question: "q2", options: ["calc_py"])],
                by: .init(route: .client), at: at))
        #expect(
            answered?.decision
                == .answeredQuestions([
                    .init(question: "Which file?", answer: "calc.py"),
                    .init(question: "Same ids, other words?", answer: "B"),
                ]))

        let typed = receipt(
            kind: .question, questions: questions,
            resolution: Resolution(
                outcome: .answered, answers: [Answer(question: "q1", text: "neither")], by: .init(route: .client),
                at: at))
        #expect(
            typed?.decision
                == .answeredQuestions([
                    .init(question: "Which file?", answer: "neither"),
                    .init(question: "Same ids, other words?", answer: nil),
                ]))
    }

    @Test func dismissedQuestionsAreNotAnswered() {
        for outcome in [Resolution.Outcome.denied, .cancelled] {
            let dismissed = receipt(
                kind: .question,
                resolution: Resolution(outcome: outcome, by: .init(route: .client), at: at))
            #expect(dismissed?.decision == .notAnswered)
        }
        let withdrawn = receipt(
            kind: .question,
            resolution: Resolution(outcome: .cancelled, by: .init(route: .agent), default: true, at: at))
        #expect(withdrawn?.decision == .cancelled)
    }

    @Test func cancelledWithoutAKnownReasonNeverInfersOneFromTheRoute() {
        for reason: Resolution.CancelReason? in [nil, .init(rawValue: "future")] {
            for fallback in [true, false] {
                let resolution = Resolution(
                    outcome: .cancelled, cancelReason: reason, by: .init(route: .client), default: fallback, at: at)
                #expect(receipt(kind: .permission, resolution: resolution)?.decision == .cancelled)
                let question = receipt(kind: .question, resolution: resolution)
                #expect(question?.decision == (reason == nil && !fallback ? .notAnswered : .cancelled))
            }
        }
        let emptyAnswer = receipt(
            kind: .question, resolution: Resolution(outcome: .answered, by: .init(route: .client), at: at))
        #expect(emptyAnswer?.decision == .notAnswered)
    }

    @Test func receiptNamesTheRespondingDevice() {
        let device = JSONValue.object(["device": .string("Mac")])
        let item = receipt(
            kind: .permission,
            resolution: Resolution(
                outcome: .denied, by: .init(route: .client), at: at,
                ext: ["_cove": .object(["by": device])]))
        #expect(item?.source == .named("Mac"))
    }

    @Test func cancelledCardsKeepTheCauseAndWhoDidIt() {
        #expect(InteractionCancelReason.allCases.map(\.rawValue) == Resolution.CancelReason.knownValues.map(\.rawValue))
        for reason in Resolution.CancelReason.knownValues {
            let item = receipt(
                kind: .question,
                resolution: Resolution(
                    outcome: .cancelled, cancelReason: reason,
                    by: .init(route: .client), at: at,
                    ext: ["_cove": .object(["by": .object(["session": .string("s2")])])]))
            #expect(item?.source == .peer(SessionPeer("s2", titles: [:])))
            guard case .cancelledBecause(let cause) = item?.decision else {
                Issue.record("Missing cancellation cause")
                continue
            }
            #expect(cause.rawValue == reason.rawValue)
        }
    }

    @Test func unknownTurnsNeedAnInterruptRequestToReportUncertainty() {
        func turn(requested: Bool) -> TimelineTurn {
            TimelineTurn(
                id: "t", status: .unknown, startedAtISO: at.rawValue, items: [], interruptionRequested: requested)
        }
        #expect(turn(requested: true).interruptionUnconfirmed)
        #expect(!turn(requested: false).interruptionUnconfirmed)
        let op = OperationRequest(
            at: at,
            ext: [
                "_cove": .object([
                    "by": .object([
                        "kind": .string("agent"), "session": .string("s2"),
                    ])
                ])
            ])
        #expect(SessionProjector.operatorPeer(op, titles: ["s2": "Review"])?.title == "Review")
    }

    @Test func permissionsSayOnceTheScopeOrTheReason() {
        let once = receipt(
            kind: .permission, options: permissionOptions,
            resolution: Resolution(outcome: .allowed, option: "allow", by: .init(route: .terminal), at: at))
        #expect(once?.decision == .allowedOnce)
        #expect(once?.source == .terminal)

        let scoped = receipt(
            kind: .permission, options: permissionOptions,
            resolution: Resolution(outcome: .allowed, option: "session", by: .init(route: .client), at: at))
        #expect(scoped?.decision == .chose(["Allow psql for this session"]))

        let denied = receipt(
            kind: .permission, options: permissionOptions,
            resolution: Resolution(
                outcome: .denied, option: "deny", reason: "use the staging db", by: .init(route: .timeout), at: at))
        #expect(denied?.decision == .denied(reason: "use the staging db"))
        #expect(denied?.source == .timeout)
    }

    @Test func anAgentsOwnDecisionNamesTheAgentAndAnUnknownRouteNamesNoOne() {
        let byAgent = receipt(
            kind: .permission, options: permissionOptions,
            resolution: Resolution(outcome: .allowed, option: "allow", by: .init(route: .agent), at: at))
        #expect(byAgent?.source == .named("Claude Code"))

        let unknown = receipt(
            kind: .permission, options: permissionOptions,
            resolution: Resolution(outcome: .allowed, option: "allow", by: .init(route: .unknown), at: at))
        #expect(unknown?.source == nil)
    }

    @Test func aFormSaysWhichFormWasFilledIn() {
        let filled = receipt(
            kind: .form, title: "Deploy preview",
            resolution: Resolution(outcome: .answered, by: .init(route: .client), at: at))
        #expect(filled?.decision == .filled(formTitle: "Deploy preview"))
    }
}
