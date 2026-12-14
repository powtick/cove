import CoveKit
import PhotosUI
import SwiftUI

/// The view keeps its original domain so a disappearing name field can only save to its own hub.
struct AccountSettingsView: View {
    let coordinator: AppCoordinator
    let domain: DomainModel
    @State private var draft: String?
    @State private var showCamera = false
    @State private var showPhotos = false
    @State private var selection: PhotosPickerItem?
    @State private var pickerFailure: SessionFailure?

    private var account: DomainProfile { domain.account }
    private var editable: Bool { domain.isReachable && account.info != nil }

    var body: some View {
        Form {
            Section {
                Menu {
                    Button {
                        showPhotos = true
                    } label: {
                        Label("Choose Photo", systemImage: "photo")
                    }
                    if UIImagePickerController.isSourceTypeAvailable(.camera) {
                        Button {
                            showCamera = true
                        } label: {
                            Label("Take Photo", systemImage: "camera")
                        }
                    }
                    if account.hasPhoto {
                        Button(role: .destructive) {
                            savePhoto(nil)
                        } label: {
                            Label("Remove Photo", systemImage: "trash")
                        }
                    }
                } label: {
                    AvatarView(account: account, preview: true, size: CoveTheme.Size.avatarLarge)
                        .frame(maxWidth: .infinity)
                }
                .accessibilityLabel("Avatar")
                .disabled(!editable || account.savingPhoto)
                .listRowBackground(Color.clear)
                if let failure = pickerFailure ?? account.photoFailure { FailureLine(failure: failure) }
            }
            Section {
                LabeledContent("Name") {
                    TextField("", text: Binding(get: { draft ?? account.name }, set: { draft = $0 }))
                        .multilineTextAlignment(.trailing)
                        .textContentType(.name)
                        .submitLabel(.done)
                        .onSubmit(saveName)
                        .disabled(!editable || account.savingName)
                }
                if let failure = account.nameFailure { FailureLine(failure: failure) }
            } header: {
                if coordinator.appStore.isMultiDomain { Text(verbatim: domain.record.name) }
            }

            if let failure = account.loadFailure, domain.isReachable {
                Section {
                    FailureLine(failure: failure)
                    Button("Retry") { coordinator.reloadProfile(domainID: domain.id) }
                }
            }
        }
        .navigationTitle("Account")
        .navigationBarTitleDisplayMode(.inline)
        .onDisappear(perform: saveName)
        .photosPicker(isPresented: $showPhotos, selection: $selection, matching: .images)
        .onChange(of: selection) { _, item in
            guard let item else { return }
            selection = nil
            Task {
                do {
                    guard let data = try await item.loadTransferable(type: Data.self) else {
                        throw PhotoProcessorError.invalidImageData
                    }
                    savePhoto(data)
                } catch {
                    pickerFailure = SessionFailure(action: .saveAvatar, error: error, machine: domain.record.name)
                }
            }
        }
        .fullScreenCover(isPresented: $showCamera) {
            CameraPickerSheet { data in
                showCamera = false
                if let data { savePhoto(data) }
            }.ignoresSafeArea()
        }
    }

    private func saveName() {
        guard let draft else { return }
        self.draft = nil
        Task { await coordinator.saveName(draft, domainID: domain.id) }
    }

    private func savePhoto(_ data: Data?) {
        pickerFailure = nil
        Task { await coordinator.savePhoto(data, domainID: domain.id) }
    }
}
