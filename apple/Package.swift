// swift-tools-version:6.2
import PackageDescription

// CoveKit: everything the iOS/iPadOS Cove app shares that is not a view —
// domains and credentials, hub connections, ABP engine, models, and cache.
// The app target (App/, built from project.yml) holds the SwiftUI views.
let package = Package(
    name: "CoveKit",
    platforms: [
        .iOS("26.0"),
        .macOS("26.0"),  // Host platform for `swift test` on macOS; app target is iOS-only.
    ],
    products: [
        .library(name: "CoveKit", targets: ["CoveKit"])
    ],
    dependencies: [
        .package(path: "../abp/swift/AgentBridgeKit")
    ],
    targets: [
        .target(name: "CoveKit", dependencies: ["AgentBridgeKit"]),
        .testTarget(name: "CoveKitTests", dependencies: ["CoveKit"]),
    ]
)
