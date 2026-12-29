import CoveKit
import PhotosUI
import SwiftUI

/// The domain's logo above its name on the hub's page (modules §4). Tapping it picks a picture, or, when there is a
/// logo, offers to change or remove it. A hub from before logos only shows the domain's character.
struct DomainLogoButton: View {
    let coordinator: AppCoordinator
    let domain: DomainModel
    @Binding var errorMessage: String?

    @State private var picking = false
    @State private var picked: PhotosPickerItem?
    @State private var saving = false

    var body: some View {
        if domain.isReachable, coordinator.takesLogo(domainID: domain.id) {
            Group {
                if domain.domainInfo?.logo == nil {
                    Button {
                        picking = true
                    } label: {
                        mark
                    }
                    .buttonStyle(CoveButtonStyle(look: .init(shape: Circle(), dims: true)))
                } else {
                    Menu {
                        Button("Choose Picture", systemImage: "photo") { picking = true }
                        Button("Remove Logo", systemImage: "trash", role: .destructive) { save { nil } }
                    } label: {
                        mark
                    }
                }
            }
            .buttonStyle(.plain)
            .disabled(saving)
            .accessibilityLabel("Change Logo")
            .photosPicker(isPresented: $picking, selection: $picked, matching: .images)
            .onChange(of: picked) { _, item in
                guard let item else { return }
                picked = nil
                save {
                    guard let data = try await item.loadTransferable(type: Data.self) else {
                        throw PhotoProcessorError.invalidImageData
                    }
                    return data
                }
            }
        } else {
            mark
        }
    }

    private var mark: some View {
        DomainMark(coordinator: coordinator, domain: domain, size: CoveTheme.Size.hero)
            .contentShape(.circle)
    }

    private func save(_ picture: @escaping () async throws -> Data?) {
        guard !saving else { return }
        saving = true
        errorMessage = nil
        Task {
            defer { saving = false }
            do {
                try await coordinator.setDomainLogo(domainID: domain.id, picture: try await picture())
            } catch is PhotoProcessorError {
                errorMessage = String(localized: "Couldn’t read this picture")
            } catch {
                errorMessage = CoveActionCopy.message(for: coordinator.classifyError(error))
            }
        }
    }
}
