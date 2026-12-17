import Foundation
import Testing

@testable import CoveKit

/// Checks for confirmed local send-failure classification, deduplication, preferences, and withdrawal.
@Suite("Local send-failure notices", .timeLimit(.minutes(1)))
struct LocalSendNoticeTests {
    @Test func classifiesOnlyDefinitivePreAcceptanceFailures() {
        let nonRetryable = CoveCallError.rpc(
            CoveRPCError(code: -32000, message: "queue full", data: .init(name: "queue_full", retryable: false)))
        let retryable = CoveCallError.rpc(
            CoveRPCError(code: -32000, message: "busy", data: .init(name: "busy", retryable: true)))
        let hostOffline = CoveCallError.rpc(
            CoveRPCError(
                code: -32000, message: "offline",
                data: .init(name: CoveErrorName.hostUnreachable.rawValue, retryable: true)))

        #expect(LocalSendNotice.isConfirmedLocalFailure(error: nonRetryable) == true)
        #expect(LocalSendNotice.isConfirmedLocalFailure(error: hostOffline) == true)
        #expect(LocalSendNotice.isConfirmedLocalFailure(error: retryable) == false)
        #expect(LocalSendNotice.isConfirmedLocalFailure(error: CoveCallError.timedOut) == false)
        #expect(LocalSendNotice.isConfirmedLocalFailure(error: CoveCallError.disconnected) == false)
        #expect(LocalSendNotice.isConfirmedLocalFailure(error: CoveCallError.notConnected) == false)
        #expect(LocalSendNotice.isConfirmedLocalFailure(error: CoveCallError.decodingFailed("bad")) == false)

        #expect(LocalSendNotice.isConfirmedLocalFailure(block: .deviceOffline(machine: "Mac mini")) == true)
        #expect(LocalSendNotice.isConfirmedLocalFailure(block: .appOutdated) == true)
        #expect(LocalSendNotice.isConfirmedLocalFailure(block: .hubOutdated) == true)
        #expect(LocalSendNotice.isConfirmedLocalFailure(block: .hubUnreachable) == false)
    }

    @Test @MainActor func postsOnlyWhenAwayRespectsPrefsDeduplicatesAndWithdraws() throws {
        let fixture = try MockHubFixture.loadDefault()
        let coordinator = AppCoordinator(
            credentialStore: InMemoryCredentialStore(),
            configStore: .inMemory(),
            wsTransport: CoordinatorMockTransport(server: CoordinatorMockServer(fixture: fixture))
        )
        let sessionA = ScopedSessionID(domainID: "hub-1", sessionID: "s-1")
        let sessionB = ScopedSessionID(domainID: "hub-1", sessionID: "s-2")
        var posted: [LocalSendNotice] = []
        var withdrawn: [[String]] = []
        coordinator.onLocalSendNotice = { posted.append($0) }
        coordinator.onWithdrawLocalSendNotices = { withdrawn.append($0) }

        // Viewing sessionA in foreground: suppressed.
        coordinator.appStore.activeSessionID = sessionA
        coordinator.setAppActive(true)
        coordinator.notifyLocalSendFailure(
            for: sessionA, inputID: "inp-1", title: "Fix stream", device: "Mac mini", agent: "codex",
            body: "Couldn't send: Mac mini is offline")
        #expect(posted.isEmpty)

        // Away on another session: posts once, deduplicated per inputID.
        coordinator.appStore.activeSessionID = sessionB
        coordinator.notifyLocalSendFailure(
            for: sessionA, inputID: "inp-1", title: "Fix stream", device: "Mac mini", agent: "codex",
            body: "Couldn't send: Mac mini is offline")
        coordinator.notifyLocalSendFailure(
            for: sessionA, inputID: "inp-1", title: "Fix stream", device: "Mac mini", agent: "codex",
            body: "Couldn't send: Mac mini is offline")
        #expect(posted.count == 1)
        #expect(posted[0].formattedTitle == "Fix stream · Mac mini")
        #expect(posted[0].body == "Couldn't send: Mac mini is offline")
        #expect(posted[0].sound == true)

        // Withdrawing one input clears it.
        coordinator.withdrawLocalSendNotice(for: sessionA, inputID: "inp-1")
        #expect(withdrawn == [[LocalSendNotice.identifier(domainID: "hub-1", inputID: "inp-1")]])

        // Error preference off suppresses; sound off posts silently.
        coordinator.notifyPrefsByDomain["hub-1"] = NotifyPrefs(pending: true, done: true, error: false, sound: true)
        coordinator.notifyLocalSendFailure(
            for: sessionA, inputID: "inp-2", title: "Fix stream", device: "Mac mini", agent: "codex",
            body: "Couldn't send: the queue is full")
        #expect(posted.count == 1)

        coordinator.notifyPrefsByDomain["hub-1"] = NotifyPrefs(pending: true, done: true, error: true, sound: false)
        coordinator.appStore.activeSessionID = sessionA
        coordinator.setAppActive(false)
        coordinator.notifyLocalSendFailure(
            for: sessionA, inputID: "inp-3", title: "Fix stream", device: "Mac mini", agent: "codex",
            body: "Couldn't send: the queue is full")
        #expect(posted.count == 2)
        #expect(posted[1].sound == false)

        // Returning to foreground while viewing sessionA withdraws its local send-failure notices.
        coordinator.setAppActive(true)
        #expect(withdrawn.last == [LocalSendNotice.identifier(domainID: "hub-1", inputID: "inp-3")])
    }
}
