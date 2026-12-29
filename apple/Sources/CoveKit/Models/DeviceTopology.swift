import Foundation

/// The same physical device can have several roles. Only the node connection determines node status.
public struct DeviceTopology {
    public let hub: Device?
    public let nodes: [Device]
    public let clients: [(device: Device, client: Client)]

    public init(devices: [Device]) {
        let sorted = devices.sorted {
            if $0.local != $1.local { return $0.local }
            let comparison = $0.name.localizedCaseInsensitiveCompare($1.name)
            return comparison == .orderedSame ? $0.id < $1.id : comparison == .orderedAscending
        }
        hub = sorted.first(where: \.isHub)
        nodes = sorted.filter { $0.node != nil }
        clients = sorted.flatMap { device in device.clients.map { (device, $0) } }
    }

    public func pendingNodes(version: String) -> Int {
        nodes.count { $0.node?.version != version }
    }
}

public enum DeviceUpdate: Equatable, Sendable {
    case idle
    case available(version: String)
    case running(done: Int, total: Int)
    case failed(nodes: Int)

    public init(_ update: Domain.Update?) {
        if let round = update?.round, round.state == .running {
            // The hub has a separate step and is not included in the wire counts.
            self = .running(done: round.done, total: round.total)
        } else if let round = update?.round, round.state == .failed {
            self = .failed(nodes: round.hub == .failed ? 0 : round.failed)
        } else if let version = update?.available?.version {
            self = .available(version: version)
        } else {
            self = .idle
        }
    }
}

extension Domain.Update {
    public var isChecking: Bool {
        checking == true
    }

    public var showChecking: Bool {
        isChecking && round?.state != .running && round?.state != .failed
    }

    public var showCheckFailure: Bool {
        checkError != nil && !isChecking && round?.state != .running && round?.state != .failed
    }
}

extension UpdateRound {
    /// Successful badges share the same deadline after the round finishes (design/modules.md §4).
    public func hideSuccessAt(linger: TimeInterval) -> Date? {
        guard let finishedAt, let date = TimeFormatter.parseISO8601(finishedAt.rawValue) else { return nil }
        return date.addingTimeInterval(linger)
    }

    public func badge(for target: UpdateTargetState?, at now: Date, hideSuccessAt: Date?) -> UpdateTargetState? {
        guard let target, target != .pending, target.isKnown else { return nil }
        if target == .done, state != .running, hideSuccessAt.map({ now < $0 }) != true { return nil }
        return target
    }
}
