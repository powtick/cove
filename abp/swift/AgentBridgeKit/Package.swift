// swift-tools-version:6.0
import PackageDescription

let package = Package(
    name: "AgentBridgeKit",
    platforms: [
        .macOS(.v14),
        .iOS(.v17),
    ],
    products: [
        .library(name: "AgentBridgeKit", targets: ["AgentBridgeKit"])
    ],
    targets: [
        .target(name: "AgentBridgeKit"),
        .testTarget(name: "AgentBridgeKitTests", dependencies: ["AgentBridgeKit"]),
    ],
    swiftLanguageModes: [.v6]
)
