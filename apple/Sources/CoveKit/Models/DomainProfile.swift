import AgentBridgeKit
import Foundation
import Observation

/// One local cache entry, never a watch cursor. The sole subscription is still "domain".
private struct CachedProfile: Codable {
    static let key = TopicKey(topic: .domain, key: "profile")
    var info: ProfileGetResult
    var photo: Data?
}

@MainActor @Observable
public final class DomainProfile {
    public fileprivate(set) var info: ProfileGetResult?
    public fileprivate(set) var photo: Data?
    public fileprivate(set) var preview: Data?
    public fileprivate(set) var savingName = false
    public fileprivate(set) var savingPhoto = false
    public fileprivate(set) var loadFailure: SessionFailure?
    public fileprivate(set) var nameFailure: SessionFailure?
    public fileprivate(set) var photoFailure: SessionFailure?

    public var name: String { info?.profile.name ?? "" }
    public var hasPhoto: Bool { info?.profile.avatar != nil }

    func restore(from partition: CachedDomainPartition) {
        guard let entry = try? partition.topicValues[CachedProfile.key]?.decode(as: CachedProfile.self) else { return }
        info = entry.info
        photo = entry.photo
    }

    func clear() {
        info = nil
        photo = nil
        preview = nil
    }
}

extension DomainRuntime {
    /// A changed notification has no profile. Read it off the event handler so the reply can be processed.
    func refreshProfile() {
        guard model.isReachable else { return }
        profileRead?.cancel()
        profileRead = Task {
            let account = model.account
            account.loadFailure = nil
            let previous = account.info?.profile
            do {
                var next = try await client.call(CoveOps.profileGet, Empty())
                try Task.checkCancellation()
                // A successful edit may have overtaken this read. Only retain the field that changed.
                if let current = account.info?.profile {
                    if current.name != previous?.name { next.profile.name = current.name }
                    if current.avatar != previous?.avatar { next.profile.avatar = current.avatar }
                }
                if next.profile.avatar != account.info?.profile.avatar { account.photo = nil }
                account.info = next
                if let ref = next.profile.avatar, account.photo == nil {
                    guard let profileTransfer, let ctx = try await client.fileTransferContext() else {
                        throw FileTransferError.noAddresses
                    }
                    let image = try await profileTransfer.download(
                        ref: ref, address: ctx.address, bearerToken: ctx.bearerToken, pinnedFingerprint: ctx.fingerprint
                    )
                    try Task.checkCancellation()
                    guard account.info?.profile.avatar == ref else { return }
                    account.photo = image.data
                }
            } catch {
                guard !Task.isCancelled else { return }
                account.loadFailure = SessionFailure(action: .readProfile, error: error, machine: model.record.name)
            }
            await saveProfileCache()
        }
    }

    fileprivate func saveProfileCache() async {
        guard !Task.isCancelled, let cache, let info = model.account.info,
            let value = try? JSONValue(encoding: CachedProfile(info: info, photo: model.account.photo))
        else { return }
        try? await cache.saveTopicValue(value, for: CachedProfile.key, hubID: model.id)
    }
}

extension AppCoordinator {
    public func reloadProfile(domainID: String) {
        runtimes[domainID]?.refreshProfile()
    }

    public func saveName(_ input: String, domainID: String) async {
        guard let runtime = runtimes[domainID] else { return }
        let account = runtime.model.account
        let name = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty, account.info != nil, !account.savingName, name != account.name else { return }
        account.savingName = true
        account.nameFailure = nil
        defer { account.savingName = false }
        do {
            let result = try await runtime.client.call(CoveOps.profileUpdate, .name(name))
            guard runtime === runtimes[domainID] else { return }
            account.info?.profile.name = result.profile.name
            await runtime.saveProfileCache()
        } catch {
            account.nameFailure = SessionFailure(action: .saveName, error: error, machine: runtime.model.record.name)
        }
    }

    /// A missing photo removes the avatar. Keep the old picture until the new reference is accepted.
    public func savePhoto(_ input: Data?, domainID: String) async {
        guard let runtime = runtimes[domainID] else { return }
        let domain = runtime.model
        let account = domain.account
        guard let info = account.info, !account.savingPhoto, input != nil || account.hasPhoto else { return }
        account.savingPhoto = true
        account.photoFailure = nil
        defer {
            account.preview = nil
            account.savingPhoto = false
        }
        do {
            var ref: String?
            if let input {
                let photo = try await ProfileRules.avatar(
                    input, maxBytes: info.avatarMaxBytes, longEdge: domain.constants.photoMaxLongEdgePx)
                guard runtime === runtimes[domainID], let fileTransferClient,
                    let ctx = try await runtime.client.fileTransferContext()
                else { throw FileTransferError.noAddresses }
                account.preview = photo.data
                let uploaded = try await fileTransferClient.upload(
                    data: photo.data, name: photo.fileName, mime: photo.mime, address: ctx.address,
                    bearerToken: ctx.bearerToken, pinnedFingerprint: ctx.fingerprint)
                ref = uploaded.ref
            }
            guard runtime === runtimes[domainID] else { return }
            let result = try await runtime.client.call(CoveOps.profileUpdate, .avatar(.init(avatar: ref)))
            guard runtime === runtimes[domainID] else { return }
            account.info?.profile.avatar = result.profile.avatar
            account.photo = account.preview
            await runtime.saveProfileCache()
        } catch {
            account.photoFailure = SessionFailure(action: .saveAvatar, error: error, machine: domain.record.name)
        }
    }
}
