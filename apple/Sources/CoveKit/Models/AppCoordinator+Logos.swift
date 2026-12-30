import AgentBridgeKit
import Foundation

/// A domain's logo (design/modules.md §4): shown on the domain filter and the hub's page, changed on the latter.
extension AppCoordinator {
    /// Whether the domain's hub takes a logo: one from before says nothing about how large it may be.
    public func takesLogo(domainID: String) -> Bool {
        appStore.domain(id: domainID)?.hello?.constants.domainLogoMaxBytes != nil
    }

    /// The logo to draw; nil while the domain has none, or its first picture is not here yet.
    public func domainLogo(_ domain: DomainModel) -> DomainLogo? {
        domain.domainInfo?.logo == nil ? nil : domainLogos[domain.id]
    }

    /// Brings the domain's current logo here: kept on this device, else downloaded once.
    public func loadDomainLogo(domainID: String) async {
        guard let ref = appStore.domain(id: domainID)?.domainInfo?.logo, domainLogos[domainID]?.ref != ref else {
            return
        }
        // Several marks of one domain ask at once.
        let loading = "\(domainID)/\(ref)"
        guard loadingLogos.insert(loading).inserted else { return }
        defer { loadingLogos.remove(loading) }
        if let kept = await logoStore.load(domainID: domainID, ref: ref) {
            domainLogos[domainID] = DomainLogo(ref: ref, data: kept)
            return
        }
        guard let fileTransferClient, let runtime = runtimes[domainID] else { return }
        await runtime.client.beginTransfer()
        defer { Task { await runtime.client.endTransfer() } }
        guard let context = try? await runtime.client.fileTransferContext(),
            let file = try? await fileTransferClient.download(
                ref: ref, address: context.address, bearerToken: context.bearerToken,
                pinnedFingerprint: context.fingerprint),
            file.contentType.hasPrefix("image/"), appStore.domain(id: domainID)?.domainInfo?.logo == ref
        else { return }
        let logo = DomainLogo(ref: ref, data: file.data)
        domainLogos[domainID] = logo
        await logoStore.save(logo, domainID: domainID)
    }

    /// Gives the domain this picture as its logo, cut to a centred square; nil takes its logo away.
    public func setDomainLogo(domainID: String, picture: Data?) async throws {
        guard let runtime = runtimes[domainID] else { throw CoveCallError.notConnected }
        var logo: DomainLogo?
        if let picture {
            let square = try PhotoProcessor.squareLogo(data: picture)
            await runtime.client.beginTransfer()
            defer { Task { await runtime.client.endTransfer() } }
            guard let fileTransferClient, let context = try await runtime.client.fileTransferContext() else {
                throw CoveCallError.notConnected
            }
            let sent = try await fileTransferClient.upload(
                data: square, name: "logo.png", mime: "image/png", address: context.address,
                bearerToken: context.bearerToken, pinnedFingerprint: context.fingerprint)
            logo = DomainLogo(ref: sent.ref, data: square)
        }
        let result = try await runtime.client.call(CoveOps.domainSetLogo, DomainSetLogoParams(logo: logo?.ref))
        runtime.model.replaceDomain(result.domain, cursor: nil)
        domainLogos[domainID] = logo
        if let logo {
            await logoStore.save(logo, domainID: domainID)
        } else {
            await logoStore.clear(domainID: domainID)
        }
    }
}
