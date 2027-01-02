// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "MobileNavigation",
    platforms: [.macOS(.v14)],
    targets: [
        .target(name: "MobileNavigation", path: "FleetFrog", sources: ["Navigation", "Library/Files", "Usage/Readings"]),
        .testTarget(name: "MobileNavigationTests", dependencies: ["MobileNavigation"], path: "Tests")
    ]
)
