import AgentBridgeKit
import Testing

@testable import CoveKit

/// components §6: a forked session's first line names the session it came from, and the name opens it.
@Suite("Fork origin")
struct ForkOriginTests {
    @Test func aForkNamesTheSessionItCameFrom() {
        let origin = SessionProjector.forkOrigin(
            SessionOrigin(kind: .fork, fromSession: "parent", fromItem: "item-9"),
            sessionTitles: ["parent": "Export CSV paging"],
            fallback: "Claude Code"
        )
        #expect(origin == SessionForkOrigin(sessionID: "parent", title: "Export CSV paging"))
    }

    @Test func anUntitledParentGoesByItsAgentAsInTheList() {
        let origin = SessionProjector.forkOrigin(
            SessionOrigin(kind: .fork, fromSession: "parent"),
            sessionTitles: [:],
            fallback: "Claude Code"
        )
        #expect(origin == SessionForkOrigin(sessionID: "parent", title: "Claude Code"))
    }

    @Test func otherOriginsSayNothing() {
        for kind: SessionOrigin.Kind in [.new, .resume, .external, .imported] {
            let origin = SessionProjector.forkOrigin(
                SessionOrigin(kind: kind, fromSession: "parent"), sessionTitles: [:], fallback: "Claude Code")
            #expect(origin == nil)
        }
        #expect(SessionProjector.forkOrigin(nil, sessionTitles: [:], fallback: "Claude Code") == nil)
        #expect(
            SessionProjector.forkOrigin(SessionOrigin(kind: .fork), sessionTitles: [:], fallback: "Claude Code") == nil)
    }
}
