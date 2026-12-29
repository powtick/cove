import CoveKit
import SwiftUI

/// The two version pages a pairing attempt can turn into (`design/modules.md` §5): this App needs an update, or the
/// hub does. Both pairing surfaces (the pasted-link page and the camera) show the same page.
enum PairingVersionGate: Equatable {
    case clientUpdate(minVersion: String)
    case hubUpdate
}

struct PairingVersionGateView: View {
    let gate: PairingVersionGate
    let appVersion: String
    let onBack: () -> Void
    let onRetry: () -> Void
    var onUpdateApp: (() -> Void)? = nil

    var body: some View {
        VStack(spacing: CoveTheme.Space.s2) {
            HStack {
                Button(action: onBack) {
                    Image(systemName: "chevron.left")
                        .font(CoveTheme.Typography.subheadlineMedium)
                        .foregroundStyle(CoveTheme.Colors.text)
                        .frame(width: CoveTheme.Size.hit, height: CoveTheme.Size.hit)
                        .background(CoveTheme.Colors.fill2, in: Circle())
                }
                .buttonStyle(.coveCircle)
                .accessibilityLabel(String(localized: "Back"))
                Spacer()
            }

            Spacer()
            CoveLogoView(size: CoveTheme.Size.hero)
            switch gate {
            case .clientUpdate(let minVersion):
                Text("App update required")
                    .font(CoveTheme.Typography.headline)
                    .foregroundStyle(CoveTheme.Colors.text)

                HStack {
                    Text("App Version")
                        .foregroundStyle(CoveTheme.Colors.text)
                    Spacer()
                    Text(appVersion)
                        .font(CoveTheme.Typography.code)
                        .foregroundStyle(CoveTheme.Colors.text3)
                }
                .padding(.top, CoveTheme.Space.s1)

                if !minVersion.isEmpty {
                    Text("Minimum app version: \(minVersion)")
                        .font(CoveTheme.Typography.footnote)
                        .foregroundStyle(CoveTheme.Colors.text2)
                }

            case .hubUpdate:
                Text("Hub update required")
                    .font(CoveTheme.Typography.headline)
                    .foregroundStyle(CoveTheme.Colors.text)

                Text("Run on the hub device")
                    .font(CoveTheme.Typography.footnote)
                    .foregroundStyle(CoveTheme.Colors.text2)
                    .frame(maxWidth: .infinity, alignment: .leading)

                CommandCopyRow(command: HubCommand.upgrade, copyTitle: "Copy command")

                Button(String(localized: "Retry"), action: onRetry)
                    .font(CoveTheme.Typography.subheadlineMedium)
                    .foregroundStyle(CoveTheme.Colors.text)
                    .frame(maxWidth: .infinity, minHeight: CoveTheme.Size.button)
                    .background(CoveTheme.Colors.fill2, in: Capsule())
                    .buttonStyle(.covePill)
                    .padding(.top, CoveTheme.Space.s1)
            }
            Spacer()
            if case .clientUpdate = gate, let onUpdateApp {
                Button(action: onUpdateApp) {
                    Text("Update in TestFlight")
                        .font(CoveTheme.Typography.subheadlineSemibold)
                        .foregroundStyle(CoveTheme.Colors.onAccent)
                        .frame(maxWidth: .infinity, minHeight: CoveTheme.Size.button)
                        .background(CoveTheme.Colors.accent, in: Capsule())
                }
                .buttonStyle(.covePill)
            }
        }
        .padding(.horizontal, CoveTheme.Space.s2)
        .padding(.bottom, CoveTheme.Space.s2)
    }
}
