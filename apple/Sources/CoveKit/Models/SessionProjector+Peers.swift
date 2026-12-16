import AgentBridgeKit
import Foundation

public struct SessionPeer: Hashable, Sendable {
    public let id: String
    public let title: String

    init(_ id: String, titles: [String: String]) {
        self.id = id
        title = titles[id] ?? id
    }
}

public struct SessionCreation: Hashable, Sendable {
    public let peer: SessionPeer
    public let agent: String
    public let device: String
    let date: Date
}

/// A domain snapshot includes all archive pages. Rebuild this index only when its sessions change.
struct SessionPeerIndex {
    private struct Creation {
        let id: String
        let agent: String
        let deviceID: String
        let date: Date
    }

    private(set) var titles: [String: String] = [:]
    private var byCreator: [String: [Creation]] = [:]

    init(_ sessions: [String: CoveSession]) {
        for (id, session) in sessions {
            let summary = session.summary
            let agent = AgentDisplay.name(for: summary.agent.id, reported: summary.agent.name)
            let title = summary.title?.trimmingCharacters(in: .whitespacesAndNewlines)
            titles[id] =
                title.flatMap { $0.isEmpty ? nil : $0 } ?? summary.ext?["_cove"]?["name"]?.stringValue
                ?? agent
            guard case .agent(let source) = session.createdBy,
                let date = TimeFormatter.parseISO8601(summary.createdAt.rawValue)
            else { continue }
            byCreator[source, default: []].append(
                Creation(id: id, agent: agent, deviceID: session.device, date: date))
        }
        byCreator = byCreator.mapValues { $0.sorted { ($0.date, $0.id) < ($1.date, $1.id) } }
    }

    func creations(by id: String, devices: [String: String]) -> [SessionCreation] {
        (byCreator[id] ?? []).map {
            SessionCreation(
                peer: .init($0.id, titles: titles), agent: $0.agent,
                device: devices[$0.deviceID] ?? $0.deviceID, date: $0.date)
        }
    }
}

extension SessionProjector {
    /// components §6: a forked session opens with “Forked from ‘original title’”. ABP's `origin` names the session it came
    /// from; its title comes from the domain's sessions, and an untitled one goes by its agent, as in the list.
    internal static func forkOrigin(
        _ origin: SessionOrigin?,
        sessionTitles: [String: String],
        fallback: String
    ) -> SessionForkOrigin? {
        guard let origin, origin.kind == .fork, let from = origin.fromSession, !from.isEmpty else { return nil }
        let title = sessionTitles[from].flatMap { $0.isEmpty ? nil : $0 } ?? fallback
        return SessionForkOrigin(sessionID: from, title: title)
    }

    /// Main-timeline items only: drops subagent items (`parent != nil` or `actor.kind == .subagent`).
    static func isMainTimelineItem(_ item: Item) -> Bool {
        item.parent == nil && item.actor.kind != .subagent
    }

    /// Visible main-timeline items (`isMainTimelineItem` and not `hidden`).
    static func isVisibleMainTimelineItem(_ item: Item) -> Bool {
        isMainTimelineItem(item) && item.hidden != true
    }

    /// Main-timeline items only: drops subagent items and `hidden` items unless a peer creation is anchored to them
    /// (in which case only the creation renders).
    static func mainTimelineItems(_ items: [Item], creationsByItem: [String: [SessionCreation]]) -> [Item] {
        items.filter { isMainTimelineItem($0) && ($0.hidden != true || creationsByItem[$0.id] != nil) }
    }

    /// Place each creation after the last item preceding it. Earlier pages may not yet be loaded.
    static func creationsAfterItems(_ creations: [SessionCreation], items: [Item]) -> [String: [SessionCreation]] {
        guard let latest = creations.last?.date else { return [:] }
        // Concurrent tools may arrive out of timestamp order. Preserve transcript order for ties.
        var anchors: [(id: String, date: Date)] = []
        for item in items {
            guard let date = TimeFormatter.parseISO8601(item.createdAt.rawValue), date <= latest else { continue }
            anchors.append((item.id, date))
        }
        anchors.sort { $0.date < $1.date }
        var result: [String: [SessionCreation]] = [:]
        var next = creations.startIndex
        var previous: String?
        for anchor in anchors {
            while next < creations.endIndex, creations[next].date < anchor.date {
                if let previous { result[previous, default: []].append(creations[next]) }
                next += 1
            }
            previous = anchor.id
        }
        if let previous { result[previous, default: []].append(contentsOf: creations[next...]) }
        return result
    }

    static func appendItem(
        _ projected: TimelineItem?, backgroundID: String?, creations: [SessionCreation]?, to items: inout [TimelineItem]
    ) {
        if case .toolCall(var call) = projected, let backgroundID {
            call.backgroundID = backgroundID
            items.append(.toolCall(call))
        } else if let projected {
            items.append(projected)
        }
        for creation in creations ?? [] { items.append(.created(creation)) }
    }

    /// Match the hub's letterText: only the outer envelope, and only for the authenticated sender.
    static func letterText(_ text: String, ext: Ext?) -> String {
        guard let from = ext?["_cove"]?["from"], from["kind"]?.stringValue == "agent",
            let sender = from["session"]?.stringValue, text.hasSuffix("</cove>")
        else { return text }
        let escaped = sender.replacingOccurrences(of: "&", with: "&amp;")
            .replacingOccurrences(of: "<", with: "&lt;").replacingOccurrences(of: ">", with: "&gt;")
            .replacingOccurrences(of: "\"", with: "&quot;")
        let start = "<cove from=\"\(escaped)\""
        guard text.hasPrefix(start) else { return text }
        var rest = text.dropFirst(start.count)
        if rest.hasPrefix(" name=\"") {
            rest = rest.dropFirst(" name=\"".count)
            guard let end = rest.firstIndex(of: "\"") else { return text }
            rest = rest[rest.index(after: end)...]
        }
        guard rest.first == ">" else { return text }
        return String(rest.dropFirst().dropLast("</cove>".count))
    }

    static func operatorPeer(_ request: OperationRequest?, titles: [String: String]) -> SessionPeer? {
        guard let by = request?.ext?["_cove"]?["by"], by["kind"]?.stringValue == "agent",
            let id = by["session"]?.stringValue
        else { return nil }
        return SessionPeer(id, titles: titles)
    }

    static func projectOrigin(
        message: ItemBody.UserMessage,
        ext: Ext?,
        sessionTitles: [String: String],
        taskNames: [String: String],
        deviceNames: [String: String],
        localDeviceID: String?
    ) -> TimelineMessageOrigin {
        if let cove = ext?["_cove"], let from = cove["from"] {
            let kind = from["kind"]?.stringValue
            if kind == "task", let taskID = from["task"]?.stringValue {
                return .task(taskID: taskID, taskName: taskNames[taskID])
            }
            if kind == "agent", let sid = from["session"]?.stringValue {
                return .agent(sessionID: sid, label: sessionTitles[sid] ?? message.from?.name)
            }
            // components §6: a device is named above the bubble only when it is not the one reading.
            if let deviceID = from["device"]?.stringValue {
                return .you(deviceName: deviceID == localDeviceID ? nil : deviceNames[deviceID] ?? deviceID)
            }
        }
        switch message.origin.normalized {
        case .client: return .you(deviceName: nil)
        case .terminal: return .terminal
        case .agent:
            return .agent(
                sessionID: message.from?.session,
                label: message.from?.name ?? message.from?.agent.map { AgentDisplay.name(for: $0) })
        case .system: return .system
        default: return .terminal
        }
    }
}
