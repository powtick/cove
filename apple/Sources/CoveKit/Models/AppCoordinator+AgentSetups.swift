import AgentBridgeKit
import Foundation

/// Installing, updating and signing in to agents (`design/modules.md` §4): each asks the hub once, and from then on the
/// node's reports say how it goes.
extension AppCoordinator {
    public func startSetup(_ kind: AgentSetupKind, agent: String, deviceID: String, domainID: String) async throws {
        guard let runtime = runtimes[domainID] else { throw CoveCallError.notConnected }
        let setups = runtime.model.agentSetups
        let key = AgentSetups.Key(device: deviceID, agent: agent)
        let id = setups.start(kind, key, of: runtime.model.devices.agent(key))
        do {
            let session = try await Self.requestSetup(kind, client: runtime.client, device: deviceID, agent: agent)
            setups.answered(id, key, session: session)
            // A command that ends at once has ended before the hub's answer.
            setups.settle(runtime.model.devices)
        } catch {
            setups.refused(id, key)
            throw error
        }
    }

    /// The setup terminal: a new one, or the one already setting this agent up.
    private static func requestSetup(
        _ kind: AgentSetupKind, client: DomainClient, device: String, agent: String
    ) async throws -> String {
        let method =
            switch kind {
            case .install: CoveOps.agentInstall
            case .update: CoveOps.agentUpdate
            case .login: CoveOps.agentLogin
            }
        do {
            let params = AgentInstallParams(requestID: UUIDv7.generate(), device: device, agent: agent)
            return try await client.call(method, params).session
        } catch CoveCallError.rpc(let error) where error.matches(.setupInProgress) {
            guard let session = error.data?.session else { throw CoveCallError.rpc(error) }
            return session
        }
    }

    /// Ends a setup's program.
    public func stopSetup(_ kind: AgentSetupKind, session: String, agent: String, deviceID: String, domainID: String)
        async throws
    {
        guard let runtime = runtimes[domainID] else { throw CoveCallError.notConnected }
        let setups = runtime.model.agentSetups
        let key = AgentSetups.Key(device: deviceID, agent: agent)
        setups.stop(kind, key, of: runtime.model.devices.agent(key), session: session)
        do {
            try await SessionWorkspaceService.closeSession(client: runtime.client, sessionID: session)
            setups.settle(runtime.model.devices)
        } catch {
            setups.stopFailed(key, session: session)
            throw error
        }
    }

    /// The output of a setup while its page is on screen.
    public func readSetup(_ session: String, domainID: String, show: @MainActor @Sendable (String) -> Void) async {
        await client(for: domainID)?.readTerminal(session, show: show)
    }

    /// Types the code a sign-in page handed back, and Return.
    public func submitSetupCode(_ code: String, session: String, domainID: String) async throws {
        guard let client = client(for: domainID) else { throw CoveCallError.notConnected }
        try await client.typeLine(code, into: session)
    }
}
