#if canImport(CryptoKit)
    import Foundation

    extension AppCoordinator {
        struct PushRegistration: Equatable {
            let token: Data
            let environment: PushRegisterParams.Environment
        }

        public var pushDomains: Set<String> {
            Set(
                appStore.domains.compactMap {
                    $0.isReachable && $0.hello?.modules.contains(.push) == true ? $0.id : nil
                })
        }

        /// Return one result per attempted domain. Only successful registrations survive until disconnect.
        @discardableResult
        public func syncPushRegistrations(token: Data, environment: PushRegisterParams.Environment) async
            -> [String: Result<Void, any Error>]
        {
            let domains = pushDomains
            pushRegistrations = pushRegistrations.filter { domains.contains($0.key) }
            let registration = PushRegistration(token: token, environment: environment)
            var results: [String: Result<Void, any Error>] = [:]
            for id in domains where pushRegistrations[id] != registration {
                if Task.isCancelled { break }
                do {
                    guard let client = client(for: id) else { throw CoveCallError.notConnected }
                    let params = try await domainStore.pushRegistration(
                        domainID: id, token: token, environment: environment)
                    try Task.checkCancellation()
                    _ = try await client.call(CoveOps.pushRegister, params)
                    try Task.checkCancellation()
                    guard client === self.client(for: id) else { throw CoveCallError.notConnected }
                    pushRegistrations[id] = registration
                    results[id] = .success(())
                } catch {
                    results[id] = .failure(error)
                }
            }
            return results
        }

        /// Only the authenticated body may identify an agent. A tap never answers an interaction.
        public func openNotification(_ payload: Data) async -> ScopedSessionID? {
            guard let message = try? JSONDecoder().decode(PushMessage.self, from: payload),
                let client = client(for: message.domain),
                let body = try? await domainStore.openPush(message), !Task.isCancelled,
                client === self.client(for: message.domain)
            else { return nil }
            let id = ScopedSessionID(domainID: message.domain, sessionID: message.session)
            if appStore.selectedDomainID != message.domain { await selectDomain(message.domain) }
            guard !Task.isCancelled, client === self.client(for: id.domainID), let session = detailModel(for: id)
            else { return nil }
            let receipt =
                message.kind == .pending
                ? TimelineReceipt.identifier(request: message.request, occurrence: message.occurrence) : nil
            session.openFromPush(rootAgent: body.background?.rootAgent, receiptID: receipt)
            return id
        }
    }
#endif
