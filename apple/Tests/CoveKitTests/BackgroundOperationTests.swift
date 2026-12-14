import AgentBridgeKit
import Foundation
import Testing

@testable import CoveKit

extension LiveBackgroundTests {
    @Test func queuedReplyIsConfirmedOnlyByTheTargetAgentsUserMessage() async throws {
        let (h, snapshot) = try await Self.subscribed()
        let method = "session/agent_message"
        try await h.server.reply(method, with: SessionAgentMessageResult(state: .queued))
        let job = try #require(h.detail.sendAgentMessage(to: "index", text: "Check this"))
        await job.value
        let message = try #require(h.detail.background.messages.first)
        #expect(message.state == .queued)
        let calls = try #require(await h.server.calls[method])
        #expect(calls.count == 1)
        #expect(calls[0]["session"] == .string(h.detail.sessionID))
        #expect(calls[0]["agent"] == .string("index"))
        #expect(calls[0]["idempotency_key"] == .string(message.id))
        var item = try #require(snapshot.items.first)
        item.body = .userMessage(.init(text: message.text, origin: .client))
        for (n, parent) in ["call-review", "call-index"].enumerated() {
            item.id = "reply-\(n)"
            item.pos = (snapshot.items.last?.pos ?? 0) + n + 1
            item.parent = parent
            try await h.server.pushEvent(
                .init(
                    session: h.detail.sessionID, epoch: snapshot.cursor.epoch,
                    seq: snapshot.cursor.seq + n + 1, event: .itemAdded(item)))
            while h.detail.background.snapshot.items.last?.id != item.id {
                try Task.checkCancellation()
                await Task.yield()
            }
            #expect(h.detail.background.messages.count == 1 - n)
        }
        try await h.server.reply(method, with: SessionAgentMessageResult(state: .delivered))
        await h.detail.sendAgentMessage(to: "done", text: "Thanks")?.value
        #expect(h.detail.background.messages.first?.state == .delivered)
    }

    @Test func busyRejectKeepsDraftWithoutWriting() async throws {
        let (h, snapshot) = try await Self.subscribed()
        var capabilities = snapshot.session.capabilities
        capabilities["session.agent_message@1"] = ["while_running": .string("reject")]
        try await h.server.pushEvent(
            .init(
                session: h.detail.sessionID, epoch: snapshot.cursor.epoch,
                seq: snapshot.cursor.seq + 1, event: .sessionUpdated(.init(capabilities: capabilities))))
        while h.detail.background.canSend("index") {
            try Task.checkCancellation()
            await Task.yield()
        }
        #expect(h.detail.sendAgentMessage(to: "index", text: "No") == nil)
        #expect(await h.server.calls["session/agent_message"] == nil)
    }

    @Test func singleAndBatchStopWaitForAuthoritativeState() async throws {
        let method = "session/background_stop"
        for (name, target) in [("claude", "serve" as String?), ("codex", nil)] {
            let (h, snapshot) = try await Self.subscribed(name)
            try await h.server.reply(method, with: EmptyResult())
            await h.detail.stopBackground(target)
            await h.detail.stopBackground(target)
            let calls = try #require(await h.server.calls[method])
            #expect(calls.count == 1)
            #expect(calls[0]["session"] == .string(h.detail.sessionID))
            #expect(calls[0]["task"] == target.map(JSONValue.string))
            #expect(calls[0]["all"] == (target == nil ? .bool(true) : nil))
            #expect(calls[0]["idempotency_key"]?.stringValue?.isEmpty == false)
            #expect(h.detail.background["serve"]?.active == true)
            #expect(target == nil ? h.detail.background.stoppingAll : h.detail.background.isStopping("serve"))
            var state = snapshot.session.state
            state.background?.tasks = []
            state.background?.incomplete = false
            try await h.server.pushEvent(
                .init(
                    session: h.detail.sessionID, epoch: snapshot.cursor.epoch,
                    seq: snapshot.cursor.seq + 1, event: .sessionUpdated(.init(state: state))))
            while h.detail.background["serve"] != nil {
                try Task.checkCancellation()
                await Task.yield()
            }
            #expect(!h.detail.background.stoppingAll && !h.detail.background.isStopping("serve"))
        }
    }

    @Test func operationErrorsStayWithTheTarget() async throws {
        let (h, _) = try await Self.subscribed()
        for (name, sentence) in [
            (CoveErrorName.unknownSubagent, "Couldn't send: this agent is no longer in the session"),
            (.invalidTarget, "Couldn't send: can't tell which agent this is"),
            (.notIdle, "Couldn't send: this agent is running"),
        ] {
            await h.server.reject("session/agent_message", name: name.rawValue)
            await h.detail.sendAgentMessage(to: "review", text: "Hello")?.value
            let message = try #require(h.detail.background.messages.last)
            #expect(message.failure?.sentence == sentence)
            #expect(!message.canRetry)
            #expect(message.failure?.details.contains(name.rawValue) == true)
        }
        for (name, sentence) in [
            (CoveErrorName.unknownTask.rawValue, "Couldn't stop: it's no longer in the background list"),
            (CoveErrorName.taskNotStoppable.rawValue, "Couldn't stop: it has ended or can't be stopped on its own"),
            (CoveErrorName.invalidTarget.rawValue, "Couldn't stop: can't tell which item this is"),
            (CoveErrorName.capabilityMissing.rawValue, "Couldn't stop all: the agent doesn't support it"),
            ("unexpected", "Couldn't stop"),
            (CoveErrorName.forbidden.rawValue, "Couldn't stop"),
        ] {
            await h.server.reject("session/background_stop", name: name)
            await h.detail.stopBackground("serve")
            let failure = try #require(h.detail.background.stopError("serve"))
            #expect(failure.sentence == sentence)
            #expect(failure.details.contains(name))
            #expect(!h.detail.background.isStopping("serve"))
        }
        let (other, _) = try await Self.subscribed("codex")
        await other.server.reject("session/background_stop", name: CoveErrorName.capabilityMissing.rawValue)
        await other.detail.stopBackground(nil)
        #expect(other.detail.background.stopError(nil)?.reason == .stopAllUnavailable)
        #expect(other.detail.failure == nil && h.detail.failure == nil)
    }

    @Test(arguments: ["question", "form", "plan_approval"])
    func nestedCardsMoveWithTheVisibleDetail(_ kind: String) async throws {
        let (h, snapshot) = try await Self.subscribed(card: kind)
        let card = try #require(h.detail.pendingCard)
        let agent = try #require(snapshot.interactions.first?.subagent?.id)
        #expect(h.detail.card(in: nil, visibleAgent: nil) == card)
        #expect(h.detail.card(in: nil, visibleAgent: "review") == nil)
        #expect(h.detail.card(in: "review", visibleAgent: "review") == card)
        #expect(h.detail.card(in: agent, visibleAgent: agent) == card)
        #expect(h.detail.card(in: nil, visibleAgent: "index") == card)
        #expect(h.detail.card(in: "index", visibleAgent: "index") == nil)
        #expect(h.detail.card(in: nil, visibleAgent: nil) == card)
    }

    @Test func answerCannotBeRepeatedWhileWaitingForTheResolvedEvent() async throws {
        let (h, _) = try await Self.subscribed()
        let card = try #require(h.detail.card(in: "review", visibleAgent: "review"))
        try await h.server.reply("interaction/respond", with: EmptyResult())
        await h.detail.respond(to: card, with: .choice("once"))
        await h.detail.respond(to: card, with: .choice("deny"))
        await h.detail.refreshFromClient()
        #expect(h.detail.card(in: nil, visibleAgent: nil) == nil)
        #expect(h.detail.background["review"]?.request == nil)
        let calls = try #require(await h.server.calls["interaction/respond"])
        #expect(calls.count == 1)
        #expect(calls[0]["interaction"] == .string(card.id))
        #expect(calls[0]["occurrence"] == .string(card.occurrence))
        #expect(calls[0]["session"] == .string(h.detail.sessionID))
        #expect(calls[0]["idempotency_key"] != nil)
    }
}
