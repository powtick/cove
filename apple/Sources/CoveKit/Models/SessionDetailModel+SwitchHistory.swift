import AgentBridgeKit
import Foundation

public struct ModelSwitchLine: Equatable, Sendable {
    public let label: String
    public let at: Date
}

public struct ModelSwitchFailure: Identifiable, Equatable, Sendable {
    public let id: String
    public let failure: SessionFailure
}

/// Receipts are immutable and scoped to one session. Only a completed history walk gives
/// us a boundary for the next refresh. A stamp alone says nothing about intervening failures.
struct SessionSwitchHistory {
    private(set) var receipts: [String: ServiceSwitchReceipt] = [:]
    var historyHead: String?
    var hadPending = false
    var refusedInput: String?
    var messageIDs: [String: String] = [:]
    var dirty = false

    mutating func merge(_ receipt: ServiceSwitchReceipt) {
        guard receipts[receipt.id] == nil else { return }
        receipts[receipt.id] = receipt
        dirty = true
    }

    mutating func merge(_ ext: Ext?, inputID: String) {
        guard let stamp = ext?["_cove"]?["service_switch"], let id = stamp["id"]?.stringValue,
            receipts[id] == nil, let receipt = try? stamp.decode(as: ServiceSwitchReceipt.self),
            receipt.inputID == inputID, receipt.outcome == .switched
        else { return }
        merge(receipt)
    }
}

extension SessionDetailModel {
    func refreshSwitchHistory() async {
        let previous = switches.historyHead
        var newest: String?
        var after: String?
        var cursors = Set<String>()
        defer { projectSwitches() }
        do {
            repeat {
                try Task.checkCancellation()
                let page = try await client.call(
                    CoveOps.sessionSwitchHistory, SessionSwitchHistoryParams(session: sessionID, after: after))
                if newest == nil { newest = page.items.first?.id }
                for receipt in page.items { switches.merge(receipt) }
                if page.items.contains(where: { $0.id == previous }) { break }
                after = page.next
                if let after, !cursors.insert(after).inserted { return }
            } while after != nil
            if let newest, switches.historyHead == previous { switches.historyHead = newest }
        } catch {
            // Keep stamps, earlier pages and any local refusal. The next sync resumes from the head.
        }
    }

    /// A sessions update can arrive before the prompt returns, including on the sending device.
    func observeSwitch(_ pending: PendingSwitch?) async {
        let cleared = switches.hadPending && pending == nil
        switches.hadPending = pending != nil
        if cleared { await refreshSwitchHistory() }
    }

    func projectSwitches(reposition: Bool = false) {
        if switches.dirty {
            switches.dirty = false
            var successes: [String: ModelSwitchLine] = [:]
            var failures: [(at: Date, row: ModelSwitchFailure)] = []
            for receipt in switches.receipts.values {
                guard let at = TimeFormatter.parseISO8601(receipt.at.rawValue) else { continue }
                let target = switchLabel(receipt.target)
                switch receipt.outcome {
                case .switched:
                    successes[receipt.inputID] = ModelSwitchLine(label: target, at: at)
                case .failed:
                    if switches.refusedInput == receipt.inputID {
                        if failure?.details == CoveErrorName.serviceSwitchFailed.rawValue { failure = nil }
                        switches.refusedInput = nil
                    }
                    let failure = SessionFailure(
                        action: .changeSetting,
                        reason: .switchRefused(
                            target: target, previous: receipt.restored.map(switchLabel), cause: receipt.reason),
                        details: receipt.reason?.rawValue ?? CoveErrorName.serviceSwitchFailed.rawValue)
                    failures.append((at, ModelSwitchFailure(id: receipt.id, failure: failure)))
                }
            }
            switchedInputs = successes
            orderedSwitchFailures = failures.sorted { ($0.at, $0.row.id) < ($1.at, $1.row.id) }
        } else if !reposition {
            return
        }

        var messages: [String: ModelSwitchLine] = [:]
        for (input, line) in switchedInputs {
            if let item = switches.messageIDs[input] { messages[item] = line }
        }
        if messages != switchedMessages { switchedMessages = messages }

        // Two chronological sequences. Failures have no user message to attach to.
        var groups: [String?: [ModelSwitchFailure]] = [:]
        var index = 0
        for (at, row) in orderedSwitchFailures {
            while index < turns.count, let start = TimeFormatter.parseISO8601(turns[index].startedAtISO), start <= at {
                index += 1
            }
            groups[index == 0 ? nil : turns[index - 1].id, default: []].append(row)
        }
        if groups != switchFailures { switchFailures = groups }
    }

    func switchLabel(_ selection: PendingSwitch) -> String {
        guard let model = selection.model, !model.isEmpty else { return NSLocalizedString("Default", comment: "") }
        return composerConfig.modelLabel(for: .init(service: selection.service, model: model, effort: selection.effort))
    }
}
