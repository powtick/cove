#if canImport(CryptoKit)
    import Foundation
    import Testing

    @testable import CoveKit

    @Suite struct NotificationDisplayTests {
        @Test func pendingKeepsTheAgentOutOfTheBody() {
            var content = PushBody(
                agent: "claude-code", interactionKind: .permission, title: "Issue", device: "Node",
                preview: "Secret command")
            func check(_ body: String) {
                #expect(
                    NotificationDisplay(kind: .pending, content: content)
                        == .show(title: "Issue · Node", body: body, agent: content.agent))
            }
            check("Request to run a command")
            content.agent = nil
            check("Request to run a command")
            content.interactionKind = .question
            content.preview = "Which file?"
            check("Question: Which file?")
            content.agent = "codex"
            content.preview = "Deploy"
            content.interactionKind = .planApproval
            check("Plan approval requested: Deploy")
            content.interactionKind = .dialog
            check("Confirmation requested: Deploy")
            content.preview = ""
            check("Waiting at a screen")
            content.interactionKind = .form
            content.preview = "Select a target"
            check("Confirmation requested: Select a target")
            content.preview = nil
            check("Waiting at a screen")
            content.preview = "Deploy"
            content.interactionKind = nil
            content.agent = nil
            check("Deploy")
        }

        @Test func anAutomationsRunHasABoltAndItsAgentBadge() {
            var content = PushBody(
                agent: "shell", task: .init(id: "t"), title: "Benchmark", device: "Node", preview: "42 passed")
            #expect(
                NotificationDisplay(kind: .done, content: content)
                    == .show(title: "Benchmark · Node", body: "42 passed", agent: "shell", automation: true))
            content.preview = nil
            content.task = .init(id: "t", reason: "host_unreachable")
            #expect(
                NotificationDisplay(kind: .error, content: content)
                    == .show(title: "Benchmark · Node", body: "Device offline", agent: "shell", automation: true))
        }

        @Test func suppressesBackgroundErrorsAndHandlesTurnFailureAndTruncatedPayloads() {
            var content = PushBody(title: "Reply", device: "Node", preview: "Sent to example.com.")
            #expect(
                NotificationDisplay(kind: .done, content: content)
                    == .show(title: "Reply · Node", body: "Sent to example.com."))
            content.preview = "Upstream returned 503"
            #expect(
                NotificationDisplay(kind: .error, content: content)
                    == .show(title: "Reply · Node", body: "Upstream returned 503"))
            content.preview = nil
            #expect(
                NotificationDisplay(kind: .error, content: content)
                    == .show(title: "Reply · Node", body: "This turn failed"))
            content.preview = "the agent exited"
            #expect(
                NotificationDisplay(kind: .error, content: content)
                    == .show(title: "Reply · Node", body: "Couldn't continue: the process quit unexpectedly"))
            let request = "input:" + String(repeating: "a", count: 64)
            for preview in ["the agent exited", nil] {
                content.preview = preview
                #expect(
                    NotificationDisplay(kind: .error, content: content, request: request)
                        == .show(title: "Reply · Node", body: "Couldn't send"))
            }
            content.preview = "Build"
            content.background = .init(task: "b", kind: "task")
            #expect(NotificationDisplay(kind: .error, content: content) == nil)
            #expect(
                NotificationDisplay(kind: .pending, content: content)
                    == .show(title: "Reply · Node", body: "Build"))
            content = .init(title: "", device: "")
            for kind in PushKind.allCases {
                let key = "COVE_PUSH_" + kind.rawValue.uppercased()
                #expect(
                    NotificationDisplay(kind: kind, content: content)
                        == .show(title: "", body: NSLocalizedString(key, comment: "")))
            }
        }
    }
#endif
