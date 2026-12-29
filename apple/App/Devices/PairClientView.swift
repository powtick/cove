import CoreImage.CIFilterBuiltins
import CoveKit
import SwiftUI
import UIKit

/// “Pair Client” page from the clients column of the device module (`design/modules.md` §4).
///
/// Asks the hub for a one-time code (`_cove/client/create_pairing`), draws the link as a QR code,
/// shares the link through the system sheet, and counts down the 10-minute expiry in place.
struct PairClientView: View {
    @Bindable var coordinator: AppCoordinator
    @Bindable var domain: DomainModel

    @State private var pairing: ClientCreatePairingResult?
    @State private var isLoading = false
    @State private var errorMessage: String?

    var body: some View {
        Form {
            if let errorMessage {
                Section {
                    HStack(spacing: CoveTheme.Space.s1) {
                        StatusDotView(state: .error, size: CoveTheme.Size.dotSmall)
                        Text(errorMessage)
                            .font(CoveTheme.Typography.footnote)
                            .foregroundStyle(CoveTheme.Colors.err)
                    }
                }
            }

            if let pairing {
                TimelineView(.periodic(from: .now, by: 1)) { context in
                    let expiresAt = TimeFormatter.parseISO8601(pairing.expiresAt.rawValue) ?? context.date
                    let remaining = expiresAt.timeIntervalSince(context.date)
                    let dead = remaining <= 0
                    Section {
                        QRCodeView(text: pairing.link)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, CoveTheme.Space.s1)
                            .opacity(dead ? CoveTheme.Opacity.disabled : 1)

                        Text(pairing.link)
                            .font(CoveTheme.Typography.code)
                            .foregroundStyle(dead ? CoveTheme.Colors.text3 : CoveTheme.Colors.text)
                            .textSelection(.enabled)
                            .strikethrough(dead)

                        if !dead {
                            ShareLink(item: pairing.link) {
                                HStack(spacing: CoveTheme.Space.s1) {
                                    Image(systemName: "square.and.arrow.up")
                                        .foregroundStyle(CoveTheme.Colors.text2)
                                    Text("Share Link")
                                        .foregroundStyle(CoveTheme.Colors.text)
                                }
                            }
                        }
                    }

                    Section {
                        expiryRow(dead: dead, remaining: remaining)
                    }
                }
            } else if isLoading {
                Section {
                    ProgressView()
                        .frame(maxWidth: .infinity)
                }
            }
        }
        .navigationTitle(String(localized: "Pair Client"))
        .navigationBarTitleDisplayMode(.inline)
        .task {
            await loadPairing()
        }
    }

    @ViewBuilder
    private func expiryRow(dead: Bool, remaining: TimeInterval) -> some View {
        if dead {
            Button {
                Task { await loadPairing() }
            } label: {
                Text("Expired · Regenerate")
                    .font(CoveTheme.Typography.footnoteMedium)
                    .foregroundStyle(CoveTheme.Colors.err)
            }
            .buttonStyle(.coveWords)
        } else {
            HStack {
                Text("Expires in")
                    .foregroundStyle(CoveTheme.Colors.text)
                Spacer()
                Text(TimeFormatter.runTimer(seconds: max(0, Int(remaining.rounded(.up)))))
                    .font(CoveTheme.Typography.code)
                    .monospacedDigit()
                    .foregroundStyle(CoveTheme.Colors.text3)
            }
        }
    }

    private func loadPairing() async {
        guard !isLoading else { return }
        isLoading = true
        errorMessage = nil
        defer { isLoading = false }
        do {
            pairing = try await coordinator.createPairing(domainID: domain.id)
        } catch {
            errorMessage = CoveActionCopy.message(for: coordinator.classifyError(error))
        }
    }
}

/// QR code drawn locally with Core Image: a one-time pairing link, a plugin's sign-in. The image is made once per text
/// in `task`, not on every body.
struct QRCodeView: View {
    let text: String
    var label: LocalizedStringKey = "Pairing QR code"
    @State private var image: UIImage?
    @State private var attempted = false

    var body: some View {
        Group {
            if let image {
                Image(uiImage: image)
                    .interpolation(.none)
                    .resizable()
                    .scaledToFit()
                    .frame(maxWidth: CoveTheme.Size.qr)
                    .accessibilityLabel(label)
            } else if attempted {
                Text("QR code unavailable")
                    .font(CoveTheme.Typography.footnote)
                    .foregroundStyle(CoveTheme.Colors.text2)
            } else {
                Color.clear.frame(maxWidth: CoveTheme.Size.qr).aspectRatio(1, contentMode: .fit)
            }
        }
        .task(id: text) {
            image = Self.makeImage(text)
            attempted = true
        }
    }

    private static func makeImage(_ text: String) -> UIImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(text.utf8)
        filter.correctionLevel = "M"
        guard let output = filter.outputImage else { return nil }
        let scaled = output.transformed(by: CGAffineTransform(scaleX: 10, y: 10))
        let context = CIContext()
        guard let cgImage = context.createCGImage(scaled, from: scaled.extent) else { return nil }
        return UIImage(cgImage: cgImage)
    }
}
