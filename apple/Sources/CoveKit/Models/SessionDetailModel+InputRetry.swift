import AgentBridgeKit
import Foundation

@MainActor
struct InputRetryClock {
    var now: () -> ContinuousClock.Instant = { .now }
    var sleep: (Duration) async throws -> Void = { try await Task.sleep(for: $0) }
}

extension SessionDetailModel {
    /// One original input, including attachment references, stays in flight. A receipt always ends this loop.
    func sendInput(_ request: Command, fallback: Command? = nil, pending: () -> Bool = { true }) async throws
        -> InputReceipt
    {
        if case .sessionCommand = request { return try await client.callABP(request) }
        var command = request
        var fallback = fallback
        let deadline = inputTime.now() + .milliseconds(SharedConstants.inputRetryWindowMs)
        var delay = SharedConstants.inputRetryFirstMs
        while true {
            do {
                return try await client.callABP(command)
            } catch {
                if let prompt = fallback, Self.isSteerFallbackError(error) {
                    command = prompt
                    fallback = nil
                    continue
                }
                let remaining = inputTime.now().duration(to: deadline)
                guard Self.retryRefusedInput(error), remaining > .zero, pending() else { throw error }
                try await inputTime.sleep(min(.milliseconds(delay), remaining))
                guard inputTime.now() < deadline, pending() else { throw error }
                delay = min(2 * delay, SharedConstants.inputRetryMaxMs)
            }
        }
    }

    nonisolated static func retryRefusedInput(_ error: any Error) -> Bool {
        guard case CoveCallError.rpc(let rpc) = error, rpc.isRetryable, !isAsyncDeliveryUncertain(error),
            !rpc.matches(.serviceSwitchFailed), rpc.name != "not_connected"
        else { return false }
        return !(rpc.matches(.conflict) && rpc.data?.reason == "topic_moving")
    }
}
