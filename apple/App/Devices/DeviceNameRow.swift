import CoveKit
import SwiftUI

/// A hub edits its domain name. A node edits the device name shared by its roles.
struct DeviceNameRow: View {
    let coordinator: AppCoordinator
    let domain: DomainModel
    var device: Device?
    @Binding var errorMessage: String?
    @State private var editing = false
    @State private var saving = false
    @State private var tooLong = false

    private var name: String { device?.name ?? domain.record.name }

    var body: some View {
        if editing {
            VStack(spacing: CoveTheme.Space.tight) {
                InlineTitleEditor(title: name, style: .title2, accepts: accepts, onFinish: finish)
                    .frame(minHeight: CoveTheme.Size.hit)
                if tooLong {
                    Text("Name too long")
                        .font(CoveTheme.Typography.footnote)
                        .foregroundStyle(CoveTheme.Colors.err)
                }
            }
        } else {
            HStack(spacing: CoveTheme.Space.s1) {
                Text(verbatim: name)
                    .font(CoveTheme.Typography.title2)
                    .foregroundStyle(CoveTheme.Colors.text)
                if device?.local == true {
                    PlaceTagView(text: String(localized: "This device"))
                }
                if domain.isReachable {
                    Button {
                        editing = true
                    } label: {
                        Image(systemName: "pencil")
                            .font(CoveTheme.Typography.footnote)
                            .foregroundStyle(CoveTheme.Colors.text3)
                            .frame(width: CoveTheme.Size.hit, height: CoveTheme.Size.hit)
                    }
                    .buttonStyle(.coveCircle)
                    .disabled(saving)
                    .accessibilityLabel("Rename")
                }
            }
        }
    }

    /// A domain's name has a longest width; a device's has none. A longer one from before may stay as it is.
    private func accepts(_ text: String) -> Bool {
        let fits = device != nil || text == name || DomainName.fits(text)
        if tooLong == fits { tooLong = !fits }
        return fits
    }

    private func finish(_ text: String?) {
        editing = false
        tooLong = false
        guard let value = text?.trimmingCharacters(in: .whitespacesAndNewlines),
            !value.isEmpty, value != name
        else { return }
        saving = true
        errorMessage = nil
        Task {
            defer { saving = false }
            do {
                if let device {
                    try await coordinator.renameDevice(domainID: domain.id, deviceID: device.id, to: value)
                } else {
                    try await coordinator.renameDomain(domainID: domain.id, to: value)
                }
            } catch {
                errorMessage = CoveActionCopy.message(for: coordinator.classifyError(error))
            }
        }
    }
}
