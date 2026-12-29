import SwiftUI
import UIKit

/// Both touch composers scroll after the same number of lines (touch composer-max).
enum ComposerLines {
    static let max = 8
}

struct ComposerRoundButton: View {
    let systemImage: String
    let enabled: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: systemImage)
                .font(CoveTheme.Typography.subheadlineSemibold)
                .foregroundStyle(enabled ? CoveTheme.Colors.onAccent : CoveTheme.Colors.text3)
                .coveIconFrame(CoveTheme.Size.send)
                .background(enabled ? CoveTheme.Colors.accent : CoveTheme.Colors.fill2, in: Circle())
        }
        .buttonStyle(.coveCircle)
        .disabled(!enabled)
    }
}

/// Stands beside the interrupt button while something is written.
struct ComposerQueueButton: View {
    let enabled: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text("Queue")
                .font(CoveTheme.Typography.subheadlineMedium)
                .foregroundStyle(CoveTheme.Colors.text)
                .padding(.horizontal, CoveTheme.Space.s1Half)
                .frame(minHeight: CoveTheme.Size.send)
                .background(CoveTheme.Colors.fill2, in: Capsule())
        }
        .buttonStyle(.covePill)
        .disabled(!enabled)
        .fixedSize()
        // Not counted where one row or two is decided (`ComposerConfigPills`).
        .frame(idealWidth: 0)
    }
}

struct ComposerAttachMenu: View {
    @Binding var picker: AttachmentPicker?

    var body: some View {
        Menu {
            Button {
                picker = .photos
            } label: {
                Label("Photo Library", systemImage: "photo.on.rectangle")
            }
            if UIImagePickerController.isSourceTypeAvailable(.camera) {
                Button {
                    picker = .camera
                } label: {
                    Label("Take Photo", systemImage: "camera")
                }
            }
            Button {
                picker = .file
            } label: {
                Label("Choose File", systemImage: "doc")
            }
        } label: {
            Image(systemName: "plus")
                .font(CoveTheme.Typography.bodyMedium)
                .foregroundStyle(CoveTheme.Colors.text2)
                .coveIconFrame(CoveTheme.Size.hit)
        }
        .buttonStyle(.coveMenuCircle)
        .accessibilityLabel("Attach")
    }
}
