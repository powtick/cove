import CoveKit
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

enum AttachmentPicker {
    case photos, camera, file
}

struct AttachmentPickers: ViewModifier {
    @Binding var picker: AttachmentPicker?
    let onPhoto: @MainActor (Data) async -> Void
    let onFile: @MainActor (URL) async -> Void
    @State private var photoItems: [PhotosPickerItem] = []

    func body(content: Content) -> some View {
        content
            .photosPicker(
                isPresented: presenting(.photos), selection: $photoItems, maxSelectionCount: 4, matching: .images
            )
            .onChange(of: photoItems) { _, items in
                guard !items.isEmpty else { return }
                photoItems = []
                Task {
                    for item in items {
                        if let data = try? await item.loadTransferable(type: Data.self) {
                            await onPhoto(data)
                        }
                    }
                }
            }
            .fileImporter(isPresented: presenting(.file), allowedContentTypes: [.item]) { result in
                if case .success(let url) = result { Task { await onFile(url) } }
            }
            .fullScreenCover(isPresented: presenting(.camera)) {
                CameraPickerSheet { data in
                    picker = nil
                    if let data { Task { await onPhoto(data) } }
                }
                .ignoresSafeArea()
            }
    }

    private func presenting(_ kind: AttachmentPicker) -> Binding<Bool> {
        Binding(get: { picker == kind }, set: { shown in picker = shown ? kind : nil })
    }
}
