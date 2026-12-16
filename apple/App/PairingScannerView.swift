import AVFoundation
import CoveKit
import SwiftUI
import UIKit
import VisionKit

/// Camera page pushed from “Scan to Connect” (`design/modules.md` §5).
///
/// A square viewfinder runs VisionKit's `DataScannerViewController`. The first scan starts pairing;
/// failures show a red line below the viewfinder and scanning resumes without a dialog.
struct PairingScannerView: View {
    @Bindable var coordinator: AppCoordinator
    let onConnected: (String) -> Void

    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    @State private var authorization: AVAuthorizationStatus = AVCaptureDevice.authorizationStatus(for: .video)
    @State private var statusText: String?
    @State private var isError = false
    @State private var isConnecting = false
    @State private var lastScannedLink: String?
    @State private var rateLimitRemaining = 0
    @State private var gate: PairingVersionGate?
    @State private var retryLink: String?

    private var scannerReady: Bool {
        authorization == .authorized && DataScannerViewController.isSupported && DataScannerViewController.isAvailable
    }

    var body: some View {
        Group {
            if let gate {
                PairingVersionGateView(
                    gate: gate,
                    appVersion: coordinator.appVersion,
                    onBack: { self.gate = nil },
                    onRetry: retryLast,
                    onUpdateApp: coordinator.appUpdate.canOpenTestFlight
                        ? { Task { await AppUpdateOpener.openTestFlight() } } : nil
                )
                .background(CoveTheme.Colors.win.ignoresSafeArea())
            } else {
                scannerContent
            }
        }
        .toolbar(.hidden, for: .navigationBar)
        .task {
            await requestCameraIfNeeded()
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active {
                authorization = AVCaptureDevice.authorizationStatus(for: .video)
            }
        }
        .pairingRateLimitCountdown(remaining: $rateLimitRemaining) { remaining in
            if remaining == 0 {
                statusText = nil
                isError = false
            } else {
                statusText = PairingFailureCopy.rateLimited(seconds: remaining)
            }
        }
    }

    private var scannerContent: some View {
        ZStack(alignment: .topLeading) {
            if scannerReady {
                DataScannerView(onScan: { payload in handleScan(payload) })
                    .ignoresSafeArea()
            } else {
                CoveTheme.Colors.term.ignoresSafeArea()
            }

            VStack(spacing: 0) {
                Spacer(minLength: CoveTheme.Space.s4)

                ZStack {
                    RoundedRectangle(cornerRadius: CoveTheme.Radius.card)
                        .strokeBorder(CoveTheme.Colors.lineStrong, lineWidth: CoveTheme.Size.stroke)
                        .aspectRatio(1, contentMode: .fit)
                        .padding(.horizontal, CoveTheme.Space.s3)

                    if !scannerReady {
                        cameraPermissionContent
                    }
                }

                Spacer(minLength: CoveTheme.Space.s2)

                if let statusText {
                    Text(statusText)
                        .font(CoveTheme.Typography.footnote)
                        .foregroundStyle(isError ? CoveTheme.Colors.err : CoveTheme.Colors.text2)
                        .multilineTextAlignment(.center)
                        .frame(maxWidth: .infinity)
                        .padding(.horizontal, CoveTheme.Space.s2)
                }

                Spacer(minLength: CoveTheme.Space.s3)
            }

            backButton
        }
    }

    private var backButton: some View {
        Button {
            dismiss()
        } label: {
            Image(systemName: "chevron.left")
                .font(CoveTheme.Typography.subheadlineMedium)
                .foregroundStyle(CoveTheme.Colors.text)
                .frame(width: CoveTheme.Size.hit, height: CoveTheme.Size.hit)
                .background(CoveTheme.Colors.glass, in: Circle())
                .overlay {
                    Circle().strokeBorder(CoveTheme.Colors.glassEdge, lineWidth: CoveTheme.Size.hairline)
                }
        }
        .buttonStyle(.plain)
        .padding(CoveTheme.Space.s2)
        .accessibilityLabel(String(localized: "Back"))
    }

    @ViewBuilder
    private var cameraPermissionContent: some View {
        if authorization == .denied || authorization == .restricted {
            Button {
                if let url = URL(string: UIApplication.openSettingsURLString) {
                    UIApplication.shared.open(url)
                }
            } label: {
                Text("Allow Camera")
                    .font(CoveTheme.Typography.subheadlineMedium)
                    .foregroundStyle(CoveTheme.Colors.text)
                    .padding(.horizontal, CoveTheme.Space.s3)
                    .frame(minHeight: CoveTheme.Size.button)
                    .background(CoveTheme.Colors.fill2, in: Capsule())
            }
            .buttonStyle(.plain)
        } else if !DataScannerViewController.isSupported {
            Text("Camera unavailable")
                .font(CoveTheme.Typography.footnote)
                .foregroundStyle(CoveTheme.Colors.text2)
        } else {
            ProgressView()
                .tint(CoveTheme.Colors.text2)
        }
    }

    private func requestCameraIfNeeded() async {
        guard DataScannerViewController.isSupported else { return }
        switch authorization {
        case .authorized, .denied, .restricted:
            return
        case .notDetermined:
            let granted = await withCheckedContinuation { continuation in
                AVCaptureDevice.requestAccess(for: .video) { granted in
                    continuation.resume(returning: granted)
                }
            }
            authorization = granted ? .authorized : .denied
        @unknown default:
            authorization = .denied
        }
    }

    private func handleScan(_ payload: String) {
        guard !isConnecting, rateLimitRemaining == 0 else { return }
        guard payload.hasPrefix(ConnectLink.prefix) else {
            showError(String(localized: "Invalid pairing link"))
            return
        }
        guard payload != lastScannedLink else { return }
        lastScannedLink = payload
        isConnecting = true
        isError = false
        statusText = String(localized: "Connecting")

        Task { @MainActor in
            do {
                let outcome = try await coordinator.pairDomain(connectLink: payload)
                switch outcome {
                case .joined(let domainID), .alreadyJoined(let domainID):
                    onConnected(domainID)
                    dismiss()
                }
            } catch let failure as AppCoordinator.PairingFailure {
                isConnecting = false
                lastScannedLink = nil
                switch failure {
                case .newerLink:
                    retryLink = payload
                    gate = .clientUpdate(minVersion: "")
                    isError = false
                    statusText = nil
                case .clientOutdated(let minVersion):
                    retryLink = payload
                    gate = .clientUpdate(minVersion: minVersion)
                    isError = false
                    statusText = nil
                case .hubOutdated:
                    retryLink = payload
                    gate = .hubUpdate
                    isError = false
                    statusText = nil
                case .rateLimited(let retryAfterS):
                    rateLimitRemaining = max(1, retryAfterS ?? PairingRateLimit.defaultSeconds)
                    statusText = PairingFailureCopy.line(for: failure)
                    isError = true
                default:
                    statusText = PairingFailureCopy.line(for: failure)
                    isError = true
                }
            } catch {
                isConnecting = false
                lastScannedLink = nil
                showError(String(localized: "Unable to reach the hub"))
            }
        }
    }

    private func retryLast() {
        guard let link = retryLink else { return }
        gate = nil
        retryLink = nil
        lastScannedLink = nil
        handleScan(link)
    }

    private func showError(_ text: String) {
        statusText = text
        isError = true
    }
}

/// SwiftUI host for VisionKit's QR-code scanner.
private struct DataScannerView: UIViewControllerRepresentable {
    let onScan: @MainActor (String) -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(onScan: onScan)
    }

    func makeUIViewController(context: Context) -> DataScannerViewController {
        let controller = DataScannerViewController(
            recognizedDataTypes: [.barcode(symbologies: [.qr])],
            qualityLevel: .balanced,
            recognizesMultipleItems: false,
            isHighFrameRateTrackingEnabled: false,
            isPinchToZoomEnabled: true,
            isGuidanceEnabled: false,
            isHighlightingEnabled: false
        )
        controller.delegate = context.coordinator
        try? controller.startScanning()
        return controller
    }

    func updateUIViewController(_ controller: DataScannerViewController, context: Context) {
        if !controller.isScanning {
            try? controller.startScanning()
        }
    }

    static func dismantleUIViewController(_ controller: DataScannerViewController, coordinator: Coordinator) {
        controller.stopScanning()
    }

    final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        private let onScan: @MainActor (String) -> Void

        init(onScan: @escaping @MainActor (String) -> Void) {
            self.onScan = onScan
        }

        nonisolated func dataScanner(
            _ dataScanner: DataScannerViewController,
            didAdd addedItems: [RecognizedItem],
            allItems: [RecognizedItem]
        ) {
            guard let payload = Self.payload(from: addedItems.first) else { return }
            MainActor.assumeIsolated {
                onScan(payload)
            }
        }

        nonisolated func dataScanner(_ dataScanner: DataScannerViewController, didTapOn item: RecognizedItem) {
            guard let payload = Self.payload(from: item) else { return }
            MainActor.assumeIsolated {
                onScan(payload)
            }
        }

        nonisolated private static func payload(from item: RecognizedItem?) -> String? {
            guard case .barcode(let barcode) = item else { return nil }
            return barcode.payloadStringValue
        }
    }
}
