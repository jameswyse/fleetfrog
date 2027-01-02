// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "MobileNavigation",
    platforms: [.macOS(.v14)],
    targets: [
        .target(name: "MobileNavigation", path: ".", sources: ["FleetFrog/Navigation", "FleetFrog/Library/Files", "FleetFrog/Notifications/Registration", "FleetFrog/Usage/Readings", "Shared/Limits"]),
        .testTarget(name: "MobileNavigationTests", dependencies: ["MobileNavigation"], path: "Tests")
    ]
)
