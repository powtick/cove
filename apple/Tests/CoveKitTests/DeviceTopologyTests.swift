import AgentBridgeKit
import Foundation
import Testing

@testable import CoveKit

@Suite(.timeLimit(.minutes(1)))
@MainActor
struct DeviceTopologyTests {
    @Test func joinCommandsDecodeWithEitherSetOfPlatforms() throws {
        let decoder = JSONDecoder()
        let base = #"{"command":"sh","token":"one-time","expires_at":"2026-12-13T00:10:00Z"}"#
        let both =
            #"{"command":"sh","windows_command":"PowerShell","token":"one-time","expires_at":"2026-12-13T00:10:00Z"}"#
        let shell = try decoder.decode(NodeCreateJoinResult.self, from: Data(base.utf8))
        var commands = try decoder.decode(NodeCreateJoinResult.self, from: Data(both.utf8))
        #expect(shell.windowsCommand == nil)
        #expect(commands.windowsCommand == "PowerShell")
        commands.windowsCommand = nil
        #expect(commands == shell)
    }

    @Test func oneCardPerRoleAndIndependentNodeStatus() async throws {
        let h = try await MenuHarness.connected()
        var device = try #require(h.domain.devices.values.first { $0.node != nil })
        let client = try #require(h.domain.devices.values.flatMap(\.clients).first)
        device.isHub = true
        device.clients = [client]
        device.online = true
        device.node?.online = false
        let topology = DeviceTopology(devices: [device])
        #expect(topology.hub?.id == device.id)
        #expect(topology.nodes.count == 1 && topology.nodes.first?.nodeOnline == false)
        #expect(topology.clients.map(\.client.id) == [client.id])
        #expect(topology.pendingNodes(version: "new") == 1)
        #expect(topology.pendingNodes(version: try #require(device.node?.version)) == 0)

        let join = NodeCreateJoinResult(
            command: "install", token: "one-time", expiresAt: .init(rawValue: "2026-12-13T00:10:00Z"))
        try await h.server.reply(CoveOps.nodeCreateJoin.name, with: join)
        let result = try await h.coordinator.createNodeJoin(domainID: h.domain.id)
        #expect(result == join)
        let sent = await h.server.calls[CoveOps.nodeCreateJoin.name] ?? []
        #expect(sent.count == 1 && sent.first?["request_id"]?.stringValue?.isEmpty == false)

        device.isHub = false
        h.domain.apply(.devices(.init(cursor: Cursor(epoch: 1, seq: 2), upserts: [device])))
        try await h.server.reply(CoveOps.nodeRemove.name, with: NodeRemoveResult(endedSessions: 1))
        try await h.coordinator.removeNode(domainID: h.domain.id, deviceID: device.id)
        let remove = await h.server.calls[CoveOps.nodeRemove.name] ?? []
        #expect(remove.count == 1 && remove.first?["device"] == .string(device.id))
        device.node = nil
        h.domain.apply(.devices(.init(cursor: Cursor(epoch: 1, seq: 3), upserts: [device])))
        #expect(h.domain.devices[device.id]?.clients == [client])
        #expect(h.domain.devices[device.id]?.node == nil)
    }

    @Test func releaseCheckFailureClearsOnNextDomainSnapshotAndKeepsCachedUpdate() async throws {
        let h = try await MenuHarness.connected()
        var info = try #require(h.domain.domainInfo)
        info.update = .init(
            available: .init(version: "1.2.0"), checking: true,
            checkError: .init(name: .releaseCheckFailed, reason: .unauthorized))
        h.domain.apply(.domain(.init(cursor: Cursor(epoch: 1, seq: 2), value: info)))
        #expect(h.domain.domainInfo?.update.isChecking == true)
        #expect(h.domain.domainInfo?.update.showChecking == true)
        #expect(h.domain.domainInfo?.update.showCheckFailure == false)
        info.update.checking = false
        h.domain.apply(.domain(.init(cursor: Cursor(epoch: 1, seq: 3), value: info)))
        #expect(h.domain.domainInfo?.update.isChecking == false)
        #expect(h.domain.domainInfo?.update.showChecking == false)
        #expect(h.domain.domainInfo?.update.showCheckFailure == true)
        #expect(DeviceUpdate(h.domain.domainInfo?.update) == .available(version: "1.2.0"))
        info.update.checkError = nil
        h.domain.apply(.domain(.init(cursor: Cursor(epoch: 1, seq: 4), value: info)))
        #expect(h.domain.domainInfo?.update.showCheckFailure == false)
    }

    @Test func manualCheckSendsUpdateCheck() async throws {
        let h = try await MenuHarness.connected()
        let info = try #require(h.domain.domainInfo)
        try await h.server.reply(CoveOps.updateCheck.name, with: UpdateCheckResult(domain: info))
        try await h.coordinator.checkUpdates(domainID: h.domain.id)
        let sent = await h.server.calls[CoveOps.updateCheck.name] ?? []
        #expect(sent.count == 1 && sent.first == .object([:]))
    }

    @Test func startTracksServerCountsRetrySkipsHubAndSuccessfulBadgesExpire() async throws {
        let h = try await MenuHarness.connected()
        var info = try #require(h.domain.domainInfo)
        let timestamp = Timestamp(rawValue: "2026-12-13T00:00:00Z")
        var round = UpdateRound(
            id: "r", version: "1.0.1", state: .running, hub: .updating,
            total: 2, done: 0, failed: 0, startedAt: timestamp)
        info.update = .init(available: .init(version: round.version))
        h.domain.replaceDomain(info, cursor: nil)
        try await h.server.reply(CoveOps.updateStart.name, with: UpdateStartResult(round: round))
        #expect(DeviceUpdate(h.domain.domainInfo?.update) == .available(version: round.version))
        try await h.coordinator.startUpdate(domainID: h.domain.id, version: round.version)
        let start = await h.server.calls[CoveOps.updateStart.name] ?? []
        #expect(start.count == 1 && start.first?["version"] == .string(round.version))
        #expect(DeviceUpdate(h.domain.domainInfo?.update) == .running(done: 0, total: 2))
        round.hub = .done
        round.done = 1
        info.update.round = round
        h.domain.apply(.domain(.init(cursor: Cursor(epoch: 1, seq: 2), value: info)))
        #expect(DeviceUpdate(h.domain.domainInfo?.update) == .running(done: 1, total: 2))
        round.state = .failed
        round.failed = 1
        round.finishedAt = timestamp
        info.update.round = round
        h.domain.apply(.domain(.init(cursor: Cursor(epoch: 1, seq: 3), value: info)))
        #expect(h.domain.hasError)
        #expect(DeviceUpdate(h.domain.domainInfo?.update) == .failed(nodes: 1))
        round.hub = .failed
        #expect(DeviceUpdate(.init(round: round)) == .failed(nodes: 0))
        round = .init(
            id: "retry", version: round.version, state: .running, total: 1,
            done: 0, failed: 0, startedAt: timestamp)
        try await h.server.reply(CoveOps.updateRetry.name, with: UpdateRetryResult(round: round))
        try await h.coordinator.retryUpdate(domainID: h.domain.id)
        let retry = await h.server.calls[CoveOps.updateRetry.name] ?? []
        #expect(retry.count == 1 && retry.first?["version"] == nil)
        #expect(retry.first?["request_id"] != start.first?["request_id"])
        #expect(h.domain.domainInfo?.update.round == round)
        let now = try #require(TimeFormatter.parseISO8601(timestamp.rawValue))
        let linger: TimeInterval = 4
        #expect(round.hideSuccessAt(linger: linger) == nil)
        #expect(round.badge(for: .pending, at: now, hideSuccessAt: nil) == nil)
        #expect(round.badge(for: .updating, at: now, hideSuccessAt: nil) == .updating)
        #expect(round.badge(for: .done, at: now, hideSuccessAt: nil) == .done)
        round.state = .done
        round.finishedAt = timestamp
        let deadline = try #require(round.hideSuccessAt(linger: linger))
        #expect(deadline == now.addingTimeInterval(linger))
        #expect(round.badge(for: .done, at: deadline.addingTimeInterval(-0.001), hideSuccessAt: deadline) == .done)
        #expect(round.badge(for: .done, at: deadline, hideSuccessAt: deadline) == nil)
        #expect(round.badge(for: .failed, at: deadline, hideSuccessAt: deadline) == .failed)
    }
}
