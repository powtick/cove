import AgentBridgeKit
import CoveKit
import Foundation
import Testing

extension BackgroundTests {
    #if DEBUG
        private func example(_ kind: String) throws -> BackgroundSnapshot {
            let preview = try BackgroundSnapshot.preview(
                "claude", from: data(), card: kind, cards: data("background-cards"))
            return try #require(preview)
        }
    #endif

    @Test func ownerMovesButAnswersOnlyOnce() throws {
        var snap = try sample()
        var work = SessionBackground(snapshot: snap)
        let card = try #require(work.card)
        #expect(work.cardOwner(visibleAgent: "review") == "review")
        #expect(work.cardOwner(visibleAgent: "inner") == "inner")
        #expect(work.cardOwner(visibleAgent: "index") == nil)
        let response = work.respond(to: card, with: .choice("once"), device: "phone", key: "1")
        let request = try #require(response)
        #expect(request.session == "s01" && request.interaction == "ask" && request.occurrence == "run-2")
        #expect(request.ext?["_cove"]?["device"] == .string("phone"))
        #expect(request.option == "once" && request.idempotencyKey == "1")
        #expect(work.respond(to: card, with: .choice("deny"), device: "phone", key: "2") == nil)
        #expect(work.card == card && work.isResponding)
        work.finishAnswer(request)
        #expect(work.card == nil && !work.isResponding)
        work.apply(snap)
        #expect(work.card == nil)
        snap.interactions[0].subagent = nil
        var unowned = SessionBackground(snapshot: snap)
        #expect(unowned.cardOwner(visibleAgent: "inner") == nil)
        #expect(unowned["review"]?.dot == .running)
        #expect(unowned.respond(to: card, with: .choice("deny"), device: "phone", key: "3")?.option == "deny")
    }

    @Test func permissionKeepsConfirmationAndReasonWithoutDeny() throws {
        var snap = try sample()
        snap.interactions[0].options = [.init(id: "always", label: "Always allow", kind: .allowAlways, persists: true)]
        var allow = SessionBackground(snapshot: snap)
        let card = try #require(allow.card)
        #expect(allow.respond(to: card, with: .choice("missing"), device: "phone", key: "unknown") == nil)
        let confirmed = allow.respond(
            to: card, with: .choice("always", allowPersist: true), device: "phone", key: "yes")
        #expect(confirmed?.option == "always" && confirmed?.allowPersist == true)
        var deny = SessionBackground(snapshot: snap)
        let response = deny.respond(to: card, with: .choice(nil, reason: "why"), device: "phone", key: "no")
        let request = try #require(response)
        #expect(request.option == nil && request.reason == "why" && request.idempotencyKey == "no")
        deny.apply(snap)
        #expect(deny.pending?.occurrence == "run-2" && deny.isResponding)
        snap.interactions[0].occurrence = "run-3"
        deny.apply(snap)
        deny.finishAnswer(request)
        #expect(deny.pending?.occurrence == "run-3" && !deny.isResponding)
        #expect(deny.respond(to: card, with: .choice("always"), device: "phone", key: "stale") == nil)
    }

    #if DEBUG
        @Test(arguments: ["stale_request", "interaction_resolving", "persist_not_confirmed"])
        func answerFailureStaysWithOccurrenceAndRetryReplaysIt(_ name: String) throws {
            var snap = try example("form")
            var work = SessionBackground(snapshot: snap)
            let card = try #require(work.card)
            let sent = work.respond(
                to: card, with: .form(["limit": .text("12"), "history": .bool(true)]), device: "phone", key: "original")
            let request = try #require(sent)
            #expect(request.action == .accept && request.values == ["limit": .number(12), "history": .bool(true)])
            let error = CoveRPCError(code: -32010, message: "rejected", data: .init(name: name))
            work.finishAnswer(request, error: error)
            #expect(work.card == card && !work.isResponding)
            #expect(work.answerFailure == SessionFailure(action: .answer, error: error, machine: ""))
            #expect(work.cardOwner(visibleAgent: "review") == "review")
            snap.interactions[0].state = .resolving
            work.apply(snap)
            #expect(work.respond(to: card, with: .retry, device: "other", key: "2") == nil)
            snap.interactions[0].state = .pending
            work.apply(snap)
            #expect(work.respond(to: card, with: .retry, device: "other", key: "3") == request)
            #expect(work.isResponding && work.answerFailure == nil)
            work.finishAnswer(request, error: error)
            snap.interactions[0].occurrence = "run-3"
            work.apply(snap)
            #expect(work.answerFailure == nil && !work.isResponding)
            let next = try #require(work.card)
            #expect(work.respond(to: next, with: .retry, device: "phone", key: "4") == nil)
            let decline = work.respond(to: next, with: .form([:], declined: true), device: "phone", key: "5")
            #expect(decline?.action == .decline && decline?.values == nil)
            work.finishAnswer(request)
            #expect(work.isResponding && work.card == next)
        }

        @Test func dismissingAQuestionDeclinesTheCurrentOccurrenceOnceWithoutAnswers() throws {
            var work = SessionBackground(snapshot: try example("question"))
            let card = try #require(work.card)
            let dismiss = InteractionAnswer.question([], dismissed: true)
            let sent = work.respond(to: card, with: dismiss, device: "phone", key: "dismiss")
            let request = try #require(sent)
            #expect(request.session == "s01" && request.interaction == "ask-question" && request.occurrence == "run-2")
            #expect(request.action == .decline && request.answers == nil)
            #expect(request.ext?["_cove"]?["device"] == .string("phone"))
            #expect(work.respond(to: card, with: dismiss, device: "phone", key: "again") == nil)
            #expect(work.card == card && work.isResponding)
            work.finishAnswer(request)
            #expect(work.card == nil && !work.isResponding)
        }

        @Test func skippingEveryQuestionDeclinesTheSetButKeepsPartialAnswers() throws {
            var snap = try example("question")
            snap.interactions[0].questions?.append(Question(id: "note", text: "What should change?", mode: .text))
            func submit(_ drafts: [QuestionAnswerDraft]) throws -> RespondParams {
                var work = SessionBackground(snapshot: snap)
                let card = try #require(work.card)
                #expect(card.questions.map(\.id) == ["scope", "note"])
                let sent = work.respond(to: card, with: .question(drafts), device: "phone", key: "skip")
                return try #require(sent)
            }

            let scope = QuestionAnswerDraft(questionID: "scope")
            let note = QuestionAnswerDraft(questionID: "note")
            let skipped = try submit([scope, note])
            #expect(skipped.action == .decline && skipped.answers == nil)
            let picked = try submit([.init(questionID: "scope", optionIDs: ["cache"]), note])
            #expect(picked.action == .accept)
            #expect(picked.answers == [Answer(question: "scope", options: ["cache"]), Answer(question: "note")])
            let typed = try submit([scope, .init(questionID: "note", text: "Keep the labels")])
            #expect(typed.action == .accept)
            #expect(typed.answers == [Answer(question: "scope"), Answer(question: "note", text: "Keep the labels")])
        }

        @Test func whereTheAgentTakesSkippedQuestionsOnlyTheAnsweredOnesAreSent() throws {
            var snap = try example("question")
            snap.interactions[0].questions?.append(Question(id: "note", text: "What should change?", mode: .text))
            snap.capabilities["interaction.question@1"] = [
                "multi_question": .bool(true), "skip_questions": .bool(true),
            ]
            func submit(_ drafts: [QuestionAnswerDraft]) throws -> RespondParams {
                var work = SessionBackground(snapshot: snap)
                let card = try #require(work.card)
                #expect(card.skipsQuestions)
                let sent = work.respond(to: card, with: .question(drafts), device: "phone", key: "skip")
                return try #require(sent)
            }

            let picked = try submit([.init(questionID: "scope", optionIDs: ["cache"]), .init(questionID: "note")])
            #expect(picked.action == .accept && picked.answers == [Answer(question: "scope", options: ["cache"])])
            let typed = try submit([.init(questionID: "scope"), .init(questionID: "note", text: "Keep the labels")])
            #expect(typed.action == .accept && typed.answers == [Answer(question: "note", text: "Keep the labels")])
            let skipped = try submit([.init(questionID: "scope"), .init(questionID: "note")])
            #expect(skipped.action == .decline && skipped.answers == nil)
            snap.capabilities["interaction.question@1"] = ["multi_question": .bool(true)]
            #expect(SessionBackground(snapshot: snap).card?.skipsQuestions == false)
        }

        @Test func questionAndPlanUseTheSameSubmissionAndReceipt() throws {
            let snap = try example("question")
            var work = SessionBackground(snapshot: snap)
            let question = try #require(work.card)
            #expect(question.kind == .question && work.cardOwner(visibleAgent: "inner") == "inner")
            let answer = QuestionAnswerDraft(questionID: "scope", optionIDs: ["cache"])
            let sent = work.respond(to: question, with: .question([answer]), device: "phone", key: "q")
            let request = try #require(sent)
            #expect(request.action == .accept && request.answers == [Answer(question: "scope", options: ["cache"])])
            work.simulate(.respond(request), now: try #require(snap.now.date), id: "receipt")
            #expect(!work.isResponding && work.card == nil && work.snapshot.state.waitingOn == nil)
            var plan = try example("plan_approval")
            work.apply(plan)
            let card = try #require(work.card)
            #expect(card.kind == .planApproval && card.planMarkdown == plan.interactions[0].subject?.plan)
            #expect(work.cardOwner(visibleAgent: "review") == "review")
            plan.interactions[0].answerable = [.terminal]
            work.apply(plan)
            #expect(work.respond(to: card, with: .choice("execute"), device: "phone", key: "blocked") == nil)
            plan.interactions[0].answerable = [.client]
            work.apply(plan)
            let changes = work.respond(to: card, with: .choice("revise", reason: "verify"), device: "phone", key: "p")
            #expect(changes?.option == "revise" && changes?.reason == "verify")
        }
    #endif
}
