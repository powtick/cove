#if canImport(CryptoKit)
    import CryptoKit
    import Foundation

    extension Data {
        fileprivate var hex: String { map { String(format: "%02x", $0) }.joined() }
    }

    extension Curve25519.KeyAgreement.PrivateKey {
        fileprivate var identifier: String { Data(SHA256.hash(data: publicKey.rawRepresentation)).hex }
    }

    extension DomainStore {
        func pushRegistration(domainID: String, token: Data, environment: PushRegisterParams.Environment)
            async throws -> PushRegisterParams
        {
            let proposed = Curve25519.KeyAgreement.PrivateKey()
            guard let raw = try await pushKey(domainID: domainID, inserting: proposed.rawRepresentation)
            else { throw CredentialStoreError.notPaired }
            let key = try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: raw)
            return PushRegisterParams(
                token: token.hex, environment: environment,
                publicKey: key.publicKey.rawRepresentation.base64EncodedString(), keyID: key.identifier)
        }

        private func recipientKey(for message: PushMessage) async throws -> Curve25519.KeyAgreement.PrivateKey {
            try message.recipientKey(await pushKey(domainID: message.domain))
        }

        func acceptsWithdrawal(_ message: PushMessage) async -> Bool {
            guard message.action == .withdrawn, message.matchesLocation else { return false }
            return (try? await recipientKey(for: message)) != nil
        }

        func openPush(_ message: PushMessage) async throws -> PushBody {
            try await message.open(using: recipientKey(for: message))
        }
    }

    extension PushMessage {
        fileprivate func recipientKey(_ raw: Data?) throws -> Curve25519.KeyAgreement.PrivateKey {
            guard let raw else { throw CredentialStoreError.pushKeyMissing }
            let key = try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: raw)
            guard keyID == key.identifier else { throw CryptoKitError.authenticationFailure }
            return key
        }

        #if canImport(Security)
            public func serviceDisplay() -> NotificationDisplay? {
                serviceDisplay(key: try? KeychainCredentialStore().notificationKey(domainID: domain))
            }
        #endif

        func serviceDisplay(key: Data?) -> NotificationDisplay? {
            guard action == .posted, let body = try? open(using: recipientKey(key)) else { return nil }
            return NotificationDisplay(kind: kind, content: body, request: request)
        }

        fileprivate var matchesLocation: Bool {
            let encoder = JSONEncoder()
            encoder.outputFormatting = [.withoutEscapingSlashes]
            guard let location = try? encoder.encode([domain, session, request, occurrence]) else { return false }
            return id == Data(SHA256.hash(data: location)).hex
        }

        /// The hub binds routing to the collapse id, then authenticates that id and the operation as GCM AAD.
        func open(using key: Curve25519.KeyAgreement.PrivateKey) throws -> PushBody {
            guard action != .withdrawn, matchesLocation,
                let sealed,
                let peer = Data(base64Encoded: sealed.ephemeralKey),
                let salt = Data(base64Encoded: sealed.salt), salt.count == 32,
                let nonce = Data(base64Encoded: sealed.nonce), nonce.count == 12,
                let bytes = Data(base64Encoded: sealed.ciphertext), bytes.count >= 16
            else { throw CryptoKitError.authenticationFailure }
            let secret = try key.sharedSecretFromKeyAgreement(
                with: Curve25519.KeyAgreement.PublicKey(rawRepresentation: peer))
            let aes = secret.hkdfDerivedSymmetricKey(
                using: SHA256.self, salt: salt,
                sharedInfo: Data("cove.push.v1".utf8), outputByteCount: 32)
            let box = try AES.GCM.SealedBox(
                nonce: .init(data: nonce), ciphertext: bytes.dropLast(16), tag: bytes.suffix(16))
            let encoder = JSONEncoder()
            encoder.outputFormatting = [.withoutEscapingSlashes]
            let aad = try encoder.encode([id, kind.rawValue, action.rawValue, keyID, previousID])
            let data = try AES.GCM.open(box, using: aes, authenticating: aad)
            return try JSONDecoder().decode(PushBody.self, from: data)
        }
    }
#endif
