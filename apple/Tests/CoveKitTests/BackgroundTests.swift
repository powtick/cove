import AgentBridgeKit
import Foundation
import Testing

@testable import CoveKit

@Suite("Session background")
struct BackgroundTests {
    func data(_ filename: String = "background") throws -> Data {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        return try Data(contentsOf: root.appendingPathComponent("design/fixtures/\(filename).json"))
    }

    @Test func sharedSessionsDecodeAsProtocolValues() throws {
        let sessions = try JSONDecoder().decode([String: BackgroundSnapshot].self, from: data())
        #expect(Set(sessions.keys) == ["claude", "codex", "agy"])
        for sample in sessions.values {
            let ids = Set(sample.items.map(\.id))
            let agents = try #require(sample.state.subagents)
            let background = try #require(sample.state.background)
            #expect(agents.contains(where: { $0.depth == 1 }))
            #expect(sample.items.compactMap(\.parent).allSatisfy(ids.contains))
            #expect((background.tasks ?? []).compactMap(\.toolCall).allSatisfy(ids.contains))
            #expect(
                sample.turns.contains(where: { $0.wake != nil })
                    == sample.capabilities.supports("session.background_wake@1"))
        }
        #expect(sessions["claude"]?.interactions.first?.subagent?.id == "inner")
        #expect(sessions["codex"]?.state.background?.incomplete == true)
    }

    func sample(_ id: String = "claude") throws -> BackgroundSnapshot {
        let sessions = try JSONDecoder().decode([String: BackgroundSnapshot].self, from: data())
        return try #require(sessions[id])
    }

    @Test func liveRootsOnlyKeepDetailsAndLaunchCards() throws {
        var snap = try sample()
        let work = SessionBackground(snapshot: snap)
        #expect(work.count == 4)
        #expect(work.sections.map(\.group) == [.agent, .task, .monitor])
        #expect(work.sections.first?.entries.map(\.id) == ["review", "index"])
        #expect(work["review"]?.dot == .waiting)
        #expect(work["failed"]?.dot == .error)
        #expect(work["done"]?.name == work["review"]?.name)
        #expect(work["done"]?.dot == nil)
        #expect(work["inner"]?.parent == "review")
        #expect(work.turns(for: nil).first?.stepGroups().exceptions.map(\.id).contains("call-done") == true)
        #expect(!work.turns(for: nil).flatMap(\.items).contains { $0.id == "call-inner" })
        #expect(work.turns(for: "review").flatMap(\.items).contains { $0.id == "call-inner" })
        #expect(work.turns(for: "inner").flatMap(\.items).contains { $0.id == "call-nested" })
        #expect(work.sections.flatMap(\.entries).map(\.id) == ["review", "index", "serve", "ci"])
        snap.state.subagents?.append(.init(id: "cancelled", status: .cancelled, depth: 1))
        snap.state.subagents?.append(.init(id: "failed-agent", status: .failed, depth: 1))
        snap.state.subagents?.append(.init(id: "ended", endedAt: snap.now, depth: 1))
        snap.state.background?.count = 0
        var updated = SessionBackground(snapshot: snap)
        #expect(updated.count == 4)
        let agent = try #require(snap.state.subagents?.firstIndex { $0.id == "index" })
        snap.state.subagents?[agent].status = .completed
        let task = try #require(snap.state.background?.tasks?.firstIndex { $0.id == "serve" })
        snap.state.background?.tasks?[task].endedAt = snap.now
        updated.apply(snap)
        #expect(updated.count == 2)
        #expect(updated.sections.flatMap(\.entries).map(\.id) == ["review", "ci"])
        #expect(updated["index"]?.status == "completed" && updated["serve"]?.endedAt == snap.now)
    }

    @Test func missingStatusRunsOnlyInActiveTasks() throws {
        var snap = try sample()
        let serve = try #require(snap.state.background?.tasks?.firstIndex { $0.id == "serve" })
        snap.state.background?.tasks?[serve].status = nil
        let work = SessionBackground(snapshot: snap)
        #expect(work["serve"]?.status == "running")
        #expect(work["serve"]?.dot == .running)
        #expect(work["serve"]?.startedAt != nil)

        var batch = try sample("codex")
        let tasks = batch.state.background?.tasks
        batch.state.background?.tasks = tasks?.map { task in
            var task = task
            task.status = nil
            return task
        }
        var all = SessionBackground(snapshot: batch)
        #expect(all.canStopAll)
        #expect(all.stop(nil, key: "all")?.all == true)
    }

    @Test(arguments: [BackgroundTask.Status.completed, .running])
    func trackedAgentShowsFailureForNonzeroExit(_ status: BackgroundTask.Status) throws {
        var snap = try sample()
        snap.interactions = []  // A pending request on the child would take priority over the error.
        let i = try #require(snap.state.background?.tasks?.firstIndex { $0.id == "review" })
        snap.state.background?.tasks?[i].status = status
        snap.state.background?.tasks?[i].exitCode = 1
        let entry = try #require(SessionBackground(snapshot: snap)["review"])
        #expect(entry.failed)
        #expect(entry.dot == .error)
        #expect(!entry.active)
    }

    @Test func endedTasksWithoutStatusDoNotDefaultToRunning() throws {
        let snap = try sample()
        let agent = try #require(snap.state.subagents?.first { $0.id == "review" })
        var tracked = try #require(snap.state.background?.tasks?.first { $0.id == agent.id })
        var command = try #require(snap.state.background?.tasks?.first { $0.id == "serve" })
        tracked.status = nil
        tracked.endedAt = snap.now
        command.status = nil
        command.endedAt = snap.now
        for entry in [
            BackgroundEntry(agent: agent, indexed: true, tracked: tracked),
            BackgroundEntry(task: command, ended: false),
        ] {
            #expect(!entry.active)
            #expect(entry.status == nil)
            #expect(entry.dot == nil)
        }
    }

    @Test func cancelledCommandIsNotAFailure() throws {
        var snap = try sample()
        var work = SessionBackground(snapshot: snap)
        let i = try #require(snap.state.background?.tasks?.firstIndex { $0.id == "serve" })
        let removed = snap.state.background?.tasks?.remove(at: i)
        var task = try #require(removed)
        task.status = .cancelled
        task.exitCode = 130
        snap.state.background?.ended?.append(task)
        #expect(work.apply(snap).isEmpty)
        #expect(work["serve"]?.dot == nil)
        #expect(work["serve"]?.failed == false)
        #expect(work.sections.map(\.group) == [.agent, .monitor])
        #expect(work.count == 3)
        #expect(work["serve"]?.status == "cancelled")
    }

    @Test func olderTurnsKeepTheirOwnStatusAndTiming() throws {
        var snap = try sample()
        var item = try #require(snap.items.first { $0.id == "note" })
        item.id = "last-note"
        item.turn = "t2"
        item.pos = 16
        snap.items.append(item)
        let agent = try #require(snap.state.subagents?.firstIndex { $0.id == "index" })
        let live = SessionBackground(snapshot: snap).turns(for: "index")
        #expect(live.map(\.status) == [.completed, .running])
        #expect(live.first?.durationSeconds == 230)
        #expect(live.first?.startedAtISO == snap.turns.first?.startedAt.rawValue)
        #expect(live.first?.endedAtISO == snap.turns.first?.endedAt?.rawValue)
        snap.state.subagents?[agent].status = .completed
        snap.state.subagents?[agent].durationMs = 250000
        snap.state.subagents?[agent].result = "Finished"
        let finished = SessionBackground(snapshot: snap).turns(for: "index")
        #expect(finished.map(\.durationSeconds) == [230, 250])
        #expect(finished.flatMap(\.items).filter { $0.id == "result-index" }.count == 1)
        #expect(finished.last?.items.last?.id == "result-index")
    }

    @Test func agentNameUsesTypeBeforeLocalization() throws {
        var snap = try sample()
        let i = try #require(snap.state.subagents?.firstIndex { $0.id == "index" })
        snap.state.subagents?[i].name = ""
        #expect(SessionBackground(snapshot: snap)["index"]?.name == "Implement")
        snap.state.subagents?[i].type = nil
        #expect(SessionBackground(snapshot: snap)["index"]?.name == "")
        snap.state.subagents?.remove(at: i)
        let launch = try #require(snap.items.firstIndex { $0.id == "call-index" })
        if case .toolCall(var tool) = snap.items[launch].body {
            tool.subagent?.name = nil
            tool.subagent?.type = nil
            snap.items[launch].body = .toolCall(tool)
        }
        #expect(SessionBackground(snapshot: snap)["index"]?.name == "")
    }

    @Test func queueAndDeliveryUseParentAndId() throws {
        var snap = try sample()
        var work = SessionBackground(snapshot: snap)
        #expect(work.send(agent: "index", text: "  ", key: "empty") == nil)
        let request = work.send(agent: "index", text: "Check", key: "x")
        #expect(
            request == SessionAgentMessageParams(session: "s01", agent: "index", text: "Check", idempotencyKey: "x"))
        #expect(work.messages.first?.state == .queued)
        work.acknowledge(key: "x", result: .queued)
        #expect(work.messages.first?.state == .queued)
        var item = try #require(snap.items.first)
        item.id = "echo"
        item.parent = "call-review"
        item.body = .userMessage(.init(text: "Check", origin: .client))
        snap.items.append(item)
        work.apply(snap)
        #expect(work.messages.count == 1)
        item.id = "echo-2"
        item.parent = "call-index"
        snap.items.append(item)
        work.apply(snap)
        #expect(work.messages.isEmpty)
        #expect(work.send(agent: "done", text: "Next", key: "y") != nil)
        #expect(work.messages.first?.state == .delivered)
        work.acknowledge(key: "y", result: .failed(.init(action: .send, reason: .unknownSubagent)))
        #expect(work.messages.first?.failure?.reason == .unknownSubagent)
        snap.capabilities["session.agent_message@1"] = ["while_running": .string("reject")]
        work.apply(snap)
        #expect(work.canCompose("index") && !work.canSend("index"))
        #expect(work.send(agent: "index", text: "Hold", key: "z") == nil)
        snap.state.subagents?.removeAll { $0.id == "done" }
        work.apply(snap)
        #expect(work["done"] != nil && !work.canCompose("done"))
    }

    @Test func stopTargetsAndTerminalRace() throws {
        var snapshot = try sample()
        var work = SessionBackground(snapshot: snapshot)
        #expect(work.canStop("ci") && work.canStop("index") && !work.canStop("failed"))
        #expect(work.stop(nil, key: "bad") == nil)
        #expect(
            work.stop("serve", key: "s")
                == SessionBackgroundStopParams(session: "s01", task: "serve", idempotencyKey: "s"))
        #expect(work.stop("serve", key: "repeat") == nil)
        #expect(work.count == 4 && work.isStopping("serve"))
        let rejected = SessionBackgroundStopParams(session: "s01", task: "serve", idempotencyKey: "s")
        work.rejectStop(rejected, failure: .init(action: .stopBackground, reason: .notStoppable))
        #expect(work.stopError("serve")?.reason == .notStoppable && !work.isStopping("serve"))
        #expect(work.stop("index", key: "a")?.task == "index")
        let i = try #require(snapshot.state.subagents?.firstIndex { $0.id == "index" })
        snapshot.state.subagents?[i].status = .completed
        snapshot.state.background?.count = 3
        work.apply(snapshot)
        #expect(!work.isStopping("index") && work["index"]?.status == "completed")
        #expect(work.count == 3)
        #expect(work.stop("ci", key: "m")?.task == "ci")
    }

    @Test func lateStopRejectionDoesNotClearNewRequest() throws {
        var work = try SessionBackground(snapshot: sample("codex"))
        let issued = work.stop(nil, key: "all")
        let old = try #require(issued)
        let failure = SessionFailure(action: .stopBackground, reason: .stopAllUnavailable)
        work.rejectStop(old, failure: failure)
        #expect(work.stopError(nil)?.reason == .stopAllUnavailable)
        #expect(!work.stoppingAll)
        #expect(work.stop(nil, key: "again") != nil)
        work.rejectStop(old, failure: failure)
        #expect(work.stopError(nil) == nil && work.stoppingAll)
    }

    @Test func visibleRowsIncludeForegroundAgentsAndMergeTrackedAgents() throws {
        var snap = try sample()
        snap.state.background?.count = 20
        snap.state.subagents?.removeAll { $0.id == "review" }
        var work = SessionBackground(snapshot: snap)
        #expect(work.count == 4)
        #expect(work.sections.first?.entries.map(\.id) == ["review", "index"])
        #expect(!work.canCompose("review"))

        snap = try sample()
        let i = try #require(snap.state.background?.tasks?.firstIndex { $0.id == "review" })
        var tasks = try #require(snap.state.background?.tasks)
        var agent = tasks.remove(at: i)
        agent.status = .failed
        snap.state.background?.tasks = tasks
        snap.state.background?.ended?.append(agent)
        work.apply(snap)
        #expect(work["review"]?.status == "failed")
        #expect(work.count == 3 && !work.waiting && !work.canStop("review"))
        #expect(work.sections.first?.entries.map(\.id) == ["index"])
    }

    @Test func stopAllIsShellOnlyAndIncompleteDoesNotFinish() throws {
        var snap = try sample("codex")
        var work = SessionBackground(snapshot: snap)
        #expect(work.count == 3 && !work.canStop("serve") && !work.canCompose("review"))
        #expect(work.stop("review", key: "bad") == nil)
        #expect(
            work.stop(nil, key: "all") == SessionBackgroundStopParams(session: "s03", all: true, idempotencyKey: "all"))
        #expect(work.stop(nil, key: "duplicate") == nil)
        #expect(work.stoppingAll && !work.isStopping("review"))
        let original = snap
        snap.state.background?.tasks = []
        work.apply(snap)
        #expect(work.count == 3 && work["serve"]?.status == "running")
        snap.state.background?.count = 1
        snap.state.background?.ended = original.state.background?.tasks?.map { task in
            var task = task
            task.status = .cancelled
            return task
        }
        work.apply(snap)
        #expect(work.count == 1 && !work.stoppingAll && !work.canStopAll)
        #expect(work["serve"]?.status == "cancelled" && work["review"]?.status == "running")
        snap.state.subagents = []
        snap.state.background?.count = 0
        work.apply(snap)
        #expect(work.count == 0)
    }

    @Test func wakeRequiresTurnCapabilityAndKnownSourceToLink() throws {
        var snap = try sample()
        let work = SessionBackground(snapshot: snap)
        #expect(work.wake(for: "t1") == nil)
        #expect(work.wake(for: "t2")?.source?.id == "failed")
        snap.state.background?.ended = []
        let fallback = SessionBackground(snapshot: snap).wake(for: "t2")
        #expect(fallback?.source == nil && fallback?.text == "bun test exited with code 1")
        snap.capabilities["session.background_wake@1"] = nil
        #expect(SessionBackground(snapshot: snap).wake(for: "t2") == nil)
        let agy = try SessionBackground(snapshot: sample("agy"))
        #expect(agy.sections.map(\.group) == [.agent, .task, .schedule])
        #expect(agy.wake(for: "t2")?.source?.name == agy["night"]?.task?.prompt?.components(separatedBy: "\n").first)
        #expect(agy.canStop("serve") && !agy.canStop("daily") && !agy.canStop("review") && !agy.canCompose("review"))
        #expect(agy.count == 3)
    }

    @Test func failuresStayOnTheToolAndOnlyRequestsNotifyOnce() throws {
        var snap = try sample()
        snap.interactions = []
        snap.state.activity = .idle
        var work = SessionBackground(snapshot: snap)
        let nested = try #require(snap.state.background?.tasks?.firstIndex { $0.id == "nested" })
        snap.state.background?.tasks?[nested].exitCode = 1
        #expect(work.apply(snap).isEmpty)
        #expect(work["nested"]?.dot == .error)
        #expect(work["review"]?.dot == .error)
        #expect(work.apply(snap).isEmpty)
        #expect(
            SessionStatusRules.dotState(
                sessionState: snap.state, pendingInteractions: 0, lastActivityAt: "", seenAt: nil,
                domainReachable: true, deviceOnline: true) == .running)
        snap.interactions = try sample().interactions
        #expect(work.apply(snap).map(\.item) == ["inner"])
        #expect(work["review"]?.dot == .waiting)
        #expect(work.apply(snap).isEmpty)
    }

    #if DEBUG
        @Test func previewStopsShellsWithoutStatus() throws {
            var snap = try sample("codex")
            let i = try #require(snap.state.background?.tasks?.firstIndex { $0.id == "serve" })
            snap.state.background?.tasks?[i].status = nil
            snap.state.background?.count = 5
            var work = SessionBackground(snapshot: snap)
            let request = work.stop(nil, key: "all")
            let stop = try #require(request)
            let now = try #require(snap.now.date)
            work.simulate(.stop(stop), now: now, id: "receipt")
            #expect(work["serve"]?.status == "cancelled")
            #expect(work["build"]?.status == "cancelled")
            #expect(work.count == 1 && !work.stoppingAll)
            #expect(work["review"]?.status == "running")
        }

        @Test func previewOnlySettlesStillRunningStops() throws {
            var snapshot = try sample()
            var work = SessionBackground(snapshot: snapshot)
            let now = try #require(snapshot.now.date)
            let request = work.stop("serve", key: "race")
            guard let request else {
                Issue.record("Expected a single stop")
                return
            }
            var command = try #require(snapshot.state.background?.tasks?.first { $0.id == "serve" })
            command.status = .completed
            snapshot.state.background?.tasks?.removeAll { $0.id == command.id }
            snapshot.state.background?.ended?.insert(command, at: 0)
            work.apply(snapshot)
            work.simulate(.stop(request), now: now, id: "receipt")
            #expect(work["serve"]?.status == "completed")
            let second = work.stop("review", key: "race2")
            guard let second else {
                Issue.record("Expected agent stop")
                return
            }
            let i = try #require(snapshot.state.subagents?.firstIndex { $0.id == "review" })
            snapshot.state.subagents?[i].status = .completed
            work.apply(snapshot)
            work.simulate(.stop(second), now: now, id: "receipt2")
            #expect(work["review"]?.status == "completed")
        }

        @Test func previewEchoAndStopRoundTrip() throws {
            var work = try SessionBackground(snapshot: sample())
            let now = try #require(work.snapshot.now.date)
            guard let message = work.send(agent: "index", text: "Read it", key: "q"),
                let stop = work.stop("ci", key: "m")
            else {
                Issue.record("Missing capability")
                return
            }
            work.simulate(.message(message), now: now, id: "queued")
            work.simulate(.stop(stop), now: now, id: "cancel")
            #expect(work["ci"]?.status == "cancelled" && work.count == 3)
            #expect(work.messages.first?.state == .queued)
            work.deliverQueued(now: now)
            #expect(work.messages.isEmpty)
            #expect(work.turns(for: "index").flatMap(\.items).filter { $0.id == "q" }.count == 1)
            #expect(!work.turns(for: nil).flatMap(\.items).contains { $0.id == "q" })
        }
    #endif
}
