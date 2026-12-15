import AgentBridgeKit
import Foundation
import Testing

@testable import CoveKit

#if canImport(Network)
    import Network
#endif

@Suite("URLSession WebSocket Transport")
struct URLSessionTransportTests {
    private static let appleDefaultMaximumMessageSize = 1_048_576

    @Test func webSocketMessageLimitMatchesHubAndFitsMaxABPFrame() {
        #expect(WebSocketTransportLimits.maximumMessageBytes == 32 * 1_024 * 1_024)
        #expect(WebSocketTransportLimits.maximumMessageBytes >= Frame.defaultMaxPayload + Frame.headerLength)
        #expect(WebSocketTransportLimits.maximumMessageBytes > Self.appleDefaultMaximumMessageSize)
    }

    #if canImport(Security) && canImport(CryptoKit)
        @Test func configuredWebSocketTaskRaisesMaximumMessageSize() throws {
            let session = URLSession(configuration: .ephemeral)
            defer { session.invalidateAndCancel() }

            let url = try #require(URL(string: "wss://hub.local:47600/abp"))
            let task = URLSessionWebSocketTransport.makeWebSocketTask(
                session: session,
                url: url,
                bearerToken: "cvc_test_token"
            )

            #expect(task.maximumMessageSize == WebSocketTransportLimits.maximumMessageBytes)
            #expect(task.maximumMessageSize != Self.appleDefaultMaximumMessageSize)
            #expect(task.maximumMessageSize >= Frame.defaultMaxPayload + Frame.headerLength)
            #expect(task.originalRequest?.value(forHTTPHeaderField: "Authorization") == "Bearer cvc_test_token")
        }
    #endif

    #if canImport(Security) && canImport(CryptoKit) && canImport(Network)
        @Test func webSocketTaskReceivesTwoMiBMessageOverLoopback() async throws {
            let payloadSize = 2 * 1_024 * 1_024
            var expectedPayload = Data(repeating: 0x5A, count: payloadSize)
            expectedPayload[0] = 0x01
            expectedPayload[payloadSize - 1] = 0xFE

            let server = try LoopbackWebSocketServer(payloadToSend: expectedPayload)
            defer { server.stop() }
            let port = try await server.start()

            let config = URLSessionConfiguration.ephemeral
            config.waitsForConnectivity = false
            config.connectionProxyDictionary = [:]
            let session = URLSession(configuration: config)
            defer { session.invalidateAndCancel() }

            let url = try #require(URL(string: "ws://127.0.0.1:\(port)/abp"))
            let task = URLSessionWebSocketTransport.makeWebSocketTask(
                session: session,
                url: url,
                bearerToken: "cvc_loopback"
            )
            defer { task.cancel(with: .normalClosure, reason: nil) }
            task.resume()

            let message = try await task.receive()
            guard case .data(let received) = message else {
                Issue.record("Expected binary WebSocket message, received \(message)")
                return
            }
            #expect(received.count == payloadSize)
            #expect(received == expectedPayload)
        }
    #endif
}

#if canImport(Security) && canImport(CryptoKit) && canImport(Network)
    // All mutable state is synchronized by `lock`; Network callbacks run on `queue`.
    private final class LoopbackWebSocketServer: @unchecked Sendable {
        private let listener: NWListener
        private let queue = DispatchQueue(label: "cove.test.loopback-ws")
        private let lock = NSLock()
        private var readyContinuation: CheckedContinuation<UInt16, any Error>?
        private var connections: [NWConnection] = []
        private let payloadToSend: Data

        init(payloadToSend: Data) throws {
            self.payloadToSend = payloadToSend
            let parameters = NWParameters.tcp
            parameters.requiredLocalEndpoint = NWEndpoint.hostPort(host: .ipv4(.loopback), port: .any)
            let wsOptions = NWProtocolWebSocket.Options()
            wsOptions.autoReplyPing = true
            wsOptions.maximumMessageSize = WebSocketTransportLimits.maximumMessageBytes
            parameters.defaultProtocolStack.applicationProtocols.insert(wsOptions, at: 0)
            self.listener = try NWListener(using: parameters)
        }

        func start() async throws -> UInt16 {
            try await withCheckedThrowingContinuation { continuation in
                lock.lock()
                readyContinuation = continuation
                lock.unlock()

                listener.stateUpdateHandler = { [weak self] state in
                    self?.handleListenerState(state)
                }
                listener.newConnectionHandler = { [weak self] connection in
                    self?.handleConnection(connection)
                }
                listener.start(queue: queue)
            }
        }

        func stop() {
            listener.stateUpdateHandler = nil
            listener.newConnectionHandler = nil
            listener.cancel()
            lock.lock()
            let active = connections
            connections.removeAll()
            let pending = readyContinuation
            readyContinuation = nil
            lock.unlock()
            for connection in active {
                connection.stateUpdateHandler = nil
                connection.cancel()
            }
            pending?.resume(throwing: CancellationError())
        }

        private func handleListenerState(_ state: NWListener.State) {
            switch state {
            case .ready:
                if let port = listener.port?.rawValue {
                    resumeReady(.success(port))
                } else {
                    resumeReady(.failure(NWError.posix(.EADDRNOTAVAIL)))
                }
            case .failed(let error):
                resumeReady(.failure(error))
            case .cancelled:
                resumeReady(.failure(CancellationError()))
            default:
                break
            }
        }

        private func resumeReady(_ result: Result<UInt16, any Error>) {
            lock.lock()
            let continuation = readyContinuation
            readyContinuation = nil
            lock.unlock()
            continuation?.resume(with: result)
        }

        private func handleConnection(_ connection: NWConnection) {
            lock.lock()
            connections.append(connection)
            lock.unlock()

            let payload = payloadToSend
            connection.stateUpdateHandler = { state in
                guard case .ready = state else { return }
                connection.stateUpdateHandler = nil
                let metadata = NWProtocolWebSocket.Metadata(opcode: .binary)
                let context = NWConnection.ContentContext(
                    identifier: "binary-message",
                    metadata: [metadata]
                )
                connection.send(
                    content: payload,
                    contentContext: context,
                    isComplete: true,
                    completion: .contentProcessed { _ in }
                )
            }
            connection.start(queue: queue)
        }
    }
#endif
