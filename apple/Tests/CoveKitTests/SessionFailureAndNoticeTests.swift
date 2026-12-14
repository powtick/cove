import AgentBridgeKit
import CoveKit
import Foundation
import Testing

@Suite("Session failures and connection notices")
struct SessionFailureAndNoticeTests {
    @Test func sentenceIsActionThenReasonAndNeverTheHubsWords() {
        let rpc = CoveRPCError(
            code: -32009, message: "node n-1 offline", rawData: .object(["name": .string("host_unreachable")]))
        let failure = SessionFailure(action: .send, error: CoveCallError.rpc(rpc), machine: "Mac mini")
        #expect(failure.sentence == "Couldn't send: Mac mini is offline")
        #expect(!failure.sentence.contains("n-1"))
        #expect(failure.details == "host_unreachable · -32009\nnode n-1 offline")
    }

    @Test func sendErrorsUseTheStableNameAndKeepTheRawMessageInDetails() {
        for (name, reason) in [
            ("queue_full", SessionFailure.Reason.queueFull),
            ("attachment_unavailable", .attachmentExpired),
            ("service_switch_failed", .serviceSwitchFailed),
        ] {
            let rpc = CoveRPCError(code: -32009, message: "original", rawData: .object(["name": .string(name)]))
            let failure = SessionFailure(action: .send, error: CoveCallError.rpc(rpc), machine: "Mac")
            #expect(failure.reason == reason)
            #expect(!failure.sentence.contains("original"))
            #expect(failure.details.hasSuffix("original"))
        }
    }

    @Test func unknownErrorsSayOnlyTheAction() {
        let rpc = CoveRPCError(code: -32000, message: "boom", rawData: .object(["name": .string("weird_thing")]))
        let failure = SessionFailure(action: .rename, error: CoveCallError.rpc(rpc), machine: "Mac")
        #expect(failure.sentence == "Couldn't rename")
        #expect(failure.details.contains("boom"))
        #expect(
            SessionFailure(action: .interrupt, error: CoveCallError.timedOut, machine: "Mac").sentence
                == "Couldn't interrupt: the hub didn't respond")
    }

    @Test func blockPicksTheWidestProblemFirst() {
        #expect(
            ConnectionNoticeRules.block(connection: .connected, deviceOnline: true, machine: "Mac") == nil)
        #expect(
            ConnectionNoticeRules.block(connection: .connected, deviceOnline: false, machine: "Mac")
                == .deviceOffline(machine: "Mac"))
        #expect(
            ConnectionNoticeRules.block(connection: .disconnected, deviceOnline: false, machine: "Mac")
                == .hubUnreachable)
        #expect(
            ConnectionNoticeRules.block(connection: .clientOutdated(minVersion: "2"), deviceOnline: true, machine: "")
                == .appOutdated)
        #expect(ComposerBlock.hubUnreachable.canRetry)
        #expect(!ComposerBlock.deviceOffline(machine: "Mac").canRetry)
    }

    @Test func hubLossWaitsOutTheGraceAndARestartWaitsLonger() {
        let start = Date(timeIntervalSince1970: 1_000)
        #expect(
            ConnectionNoticeRules.showsAt(.deviceOffline(machine: "Mac"), since: start, hubRestarting: false)
                == start.addingTimeInterval(1.5))
        #expect(
            ConnectionNoticeRules.showsAt(.hubUnreachable, since: start, hubRestarting: false)
                == start.addingTimeInterval(8))
        #expect(
            ConnectionNoticeRules.showsAt(.hubUnreachable, since: start, hubRestarting: true)
                == start.addingTimeInterval(30))
    }

    @Test @MainActor func aRestartTheHubAnnouncedHoldsForTheWholeOutage() {
        let fingerprint = Fingerprint(strictBase64: Data(repeating: 0x33, count: 32).base64EncodedString())!
        let record = DomainRecord(id: "hub-1", name: "W", addresses: ["https://h.test"], fingerprint: fingerprint)
        let domain = DomainModel(record: record)
        domain.apply(.stateChanged(.connected))
        domain.apply(.closing(.hubRestarting, disposition: .reconnect))
        domain.apply(.stateChanged(.reconnecting(attempt: 1, delayMs: 500, lastFailure: nil)))
        domain.apply(.stateChanged(.connecting(address: "h.test", attempt: 2)))
        domain.apply(.stateChanged(.reconnecting(attempt: 2, delayMs: 1000, lastFailure: .network("refused"))))
        #expect(domain.hubAnnouncedRestart)
        domain.apply(.stateChanged(.connected))
        #expect(!domain.hubAnnouncedRestart)
        domain.apply(.stateChanged(.reconnecting(attempt: 1, delayMs: 500, lastFailure: .network("reset"))))
        #expect(!domain.hubAnnouncedRestart)
    }

    @Test func homeSaysOnlyWhatItAloneCanFix() {
        #expect(!DomainNoticeKind.unreachable.isSaidOnHome)
        #expect(!DomainNoticeKind.hubOutdated.isSaidOnHome)
        #expect(!DomainNoticeKind.clientOutdated(minVersion: "2.0").isSaidOnHome)
        #expect(DomainNoticeKind.credentialUnreadable.isSaidOnHome)
    }

    @Test @MainActor func domainRecordsWhenTheHubWentAwayFromTheInjectedClock() {
        let fingerprint = Fingerprint(strictBase64: Data(repeating: 0x33, count: 32).base64EncodedString())!
        let record = DomainRecord(id: "hub-1", name: "W", addresses: ["https://h.test"], fingerprint: fingerprint)
        let clock = TestClock(Date(timeIntervalSince1970: 100))
        let domain = DomainModel(record: record, now: { clock.now })
        #expect(domain.unreachableSince == Date(timeIntervalSince1970: 100))
        domain.apply(.stateChanged(.connected))
        #expect(domain.unreachableSince == nil)
        clock.now = Date(timeIntervalSince1970: 250)
        domain.apply(.stateChanged(.reconnecting(attempt: 1, delayMs: 500, lastFailure: nil)))
        #expect(domain.unreachableSince == Date(timeIntervalSince1970: 250))
        clock.now = Date(timeIntervalSince1970: 260)
        domain.apply(.stateChanged(.connecting(address: "h", attempt: 2)))
        #expect(domain.unreachableSince == Date(timeIntervalSince1970: 250))
    }
}

// Tests mutate it on one thread between steps only.
private final class TestClock: @unchecked Sendable {
    var now: Date
    init(_ now: Date) { self.now = now }
}
