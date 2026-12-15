#if canImport(Security) && canImport(CryptoKit)
    import Foundation
    import Security

    /// `URLSessionDelegate` enforcing strict SPKI SHA-256 certificate pinning for a single hub fingerprint.
    ///
    /// Rejects any server certificate whose leaf SubjectPublicKeyInfo SHA-256 does not match the
    /// expected ``Fingerprint`` in constant time, without falling back to system CAs.
    // Stored properties are immutable after init except `pinMismatchDetected`, guarded by `lock`.
    private final class PinnedTLSDelegate: NSObject, URLSessionDelegate, URLSessionTaskDelegate,
        URLSessionWebSocketDelegate, @unchecked Sendable  // Synchronized via `lock` for mutable flag.
    {
        private let expectedFingerprint: Fingerprint
        private let lock = NSLock()
        private var pinMismatchDetected = false
        private let onOpen: (@Sendable () -> Void)?

        init(expectedFingerprint: Fingerprint, onOpen: (@Sendable () -> Void)? = nil) {
            self.expectedFingerprint = expectedFingerprint
            self.onOpen = onOpen
        }

        var didFailPinning: Bool {
            lock.lock()
            defer { lock.unlock() }
            return pinMismatchDetected
        }

        func urlSession(
            _ session: URLSession,
            didReceive challenge: URLAuthenticationChallenge,
            completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
        ) {
            guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
                let serverTrust = challenge.protectionSpace.serverTrust
            else {
                completionHandler(.cancelAuthenticationChallenge, nil)
                return
            }

            guard let chain = SecTrustCopyCertificateChain(serverTrust) as? [SecCertificate],
                let leaf = chain.first
            else {
                markPinMismatch()
                completionHandler(.cancelAuthenticationChallenge, nil)
                return
            }

            let certDER = SecCertificateCopyData(leaf) as Data
            guard let actual = Fingerprint.fromCertificateDER(certDER),
                actual.matches(expectedFingerprint)
            else {
                markPinMismatch()
                completionHandler(.cancelAuthenticationChallenge, nil)
                return
            }

            completionHandler(.useCredential, URLCredential(trust: serverTrust))
        }

        func urlSession(
            _ session: URLSession,
            task: URLSessionTask,
            willPerformHTTPRedirection response: HTTPURLResponse,
            newRequest request: URLRequest,
            completionHandler: @escaping (URLRequest?) -> Void
        ) {
            // Hubs never redirect; refuse redirects as defense-in-depth against credential leakage.
            completionHandler(nil)
        }

        func urlSession(
            _ session: URLSession,
            webSocketTask: URLSessionWebSocketTask,
            didOpenWithProtocol protocol: String?
        ) {
            onOpen?()
        }

        private func markPinMismatch() {
            lock.lock()
            pinMismatchDetected = true
            lock.unlock()
        }
    }

    /// Apple `URLSessionWebSocketTask` connection pinned to a hub certificate fingerprint.
    // Immutable `URLSession` / `URLSessionWebSocketTask` handles; mutable `closed` guarded by `lock`.
    private final class URLSessionWebSocketConnection: WebSocketConnection, @unchecked Sendable {
        let events: AsyncStream<TransportEvent>
        private let continuation: AsyncStream<TransportEvent>.Continuation
        private let session: URLSession
        private let task: URLSessionWebSocketTask
        private let delegate: PinnedTLSDelegate
        private let lock = NSLock()
        private var closed = false

        init(url: URL, bearerToken: String, pinnedFingerprint: Fingerprint) {
            let (stream, continuation) = AsyncStream.makeStream(of: TransportEvent.self)
            self.events = stream
            self.continuation = continuation

            let delegate = PinnedTLSDelegate(expectedFingerprint: pinnedFingerprint) {
                continuation.yield(.opened)
            }
            self.delegate = delegate

            let config = URLSessionConfiguration.ephemeral
            config.waitsForConnectivity = false
            self.session = URLSession(configuration: config, delegate: delegate, delegateQueue: nil)

            self.task = URLSessionWebSocketTransport.makeWebSocketTask(
                session: session,
                url: url,
                bearerToken: bearerToken
            )
            self.task.resume()
            startReceiving()
        }

        func send(_ data: Data) async throws {
            try await task.send(.data(data))
        }

        func close(code: Int, reason: String?) async {
            let closeCode = URLSessionWebSocketTask.CloseCode(rawValue: code) ?? .normalClosure
            let reasonData = reason.flatMap { $0.data(using: .utf8) }
            task.cancel(with: closeCode, reason: reasonData)
            finish(with: .normal)
        }

        private func startReceiving() {
            Task { [weak self] in
                guard let self else { return }
                while !self.isClosed {
                    do {
                        let message = try await self.task.receive()
                        switch message {
                        case .data(let data):
                            self.continuation.yield(.binary(data))
                        case .string(let text):
                            if let data = text.data(using: .utf8) {
                                self.continuation.yield(.binary(data))
                            }
                        @unknown default:
                            break
                        }
                    } catch {
                        let closeReason = self.classifyError(error)
                        self.finish(with: closeReason)
                        return
                    }
                }
            }
        }

        private var isClosed: Bool {
            lock.lock()
            defer { lock.unlock() }
            return closed
        }

        private func finish(with reason: TransportClose) {
            lock.lock()
            let alreadyClosed = closed
            closed = true
            lock.unlock()
            guard !alreadyClosed else { return }
            continuation.yield(.closed(reason))
            continuation.finish()
            session.invalidateAndCancel()
        }

        private func classifyError(_ error: Error) -> TransportClose {
            if delegate.didFailPinning {
                return .tlsPinMismatch
            }
            if let httpResponse = task.response as? HTTPURLResponse, httpResponse.statusCode == 401 {
                return .unauthorized(errorName: nil)
            }
            return .network(error.localizedDescription)
        }
    }

    /// Production ``WebSocketTransport`` backed by `URLSessionWebSocketTask` with SPKI TLS pinning.
    public struct URLSessionWebSocketTransport: WebSocketTransport {
        public init() {}

        public func connect(
            url: URL,
            bearerToken: String,
            pinnedFingerprint: Fingerprint
        ) async throws -> any WebSocketConnection {
            try Task.checkCancellation()
            return URLSessionWebSocketConnection(
                url: url,
                bearerToken: bearerToken,
                pinnedFingerprint: pinnedFingerprint
            )
        }

        /// Builds a WebSocket task configured with ``WebSocketTransportLimits/maximumMessageBytes`` before `resume()`.
        static func makeWebSocketTask(
            session: URLSession,
            url: URL,
            bearerToken: String
        ) -> URLSessionWebSocketTask {
            var request = URLRequest(url: url)
            request.setValue("Bearer \(bearerToken)", forHTTPHeaderField: "Authorization")
            let task = session.webSocketTask(with: request)
            task.maximumMessageSize = WebSocketTransportLimits.maximumMessageBytes
            return task
        }
    }

    /// Production ``HTTPTransport`` backed by `URLSession` with the same SPKI TLS pinning.
    public struct URLSessionHTTPTransport: HTTPTransport {
        public init() {}

        public func send(
            _ request: HTTPRequest,
            address: String,
            pinnedFingerprint: Fingerprint
        ) async throws -> HTTPResponse {
            guard let url = HubAddress.httpsURL(address: address, path: request.path) else {
                throw ConnectionFailure.invalidAddress(address)
            }
            let delegate = PinnedTLSDelegate(expectedFingerprint: pinnedFingerprint)
            let config = URLSessionConfiguration.ephemeral
            config.waitsForConnectivity = false
            config.timeoutIntervalForRequest = 15
            config.timeoutIntervalForResource = 30
            let session = URLSession(configuration: config, delegate: delegate, delegateQueue: nil)
            defer { session.finishTasksAndInvalidate() }

            var urlRequest = URLRequest(url: url)
            urlRequest.httpMethod = request.method
            urlRequest.httpBody = request.body
            for (key, value) in request.headers {
                urlRequest.setValue(value, forHTTPHeaderField: key)
            }
            if let bearerToken = request.bearerToken {
                urlRequest.setValue("Bearer \(bearerToken)", forHTTPHeaderField: "Authorization")
            }

            let data: Data
            let response: URLResponse
            do {
                (data, response) = try await session.data(for: urlRequest)
            } catch {
                if delegate.didFailPinning {
                    throw ConnectionFailure.fingerprintMismatch
                }
                throw ConnectionFailure.network(error.localizedDescription)
            }

            guard let http = response as? HTTPURLResponse else {
                throw ConnectionFailure.network("Non-HTTP response")
            }
            var headers: [String: String] = [:]
            for (key, value) in http.allHeaderFields {
                if let name = key as? String, let text = value as? String {
                    headers[name] = text
                }
            }
            return HTTPResponse(statusCode: http.statusCode, headers: headers, body: data)
        }
    }
#endif
