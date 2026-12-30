// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "MobileNavigation",
    platforms: [.macOS(.v14)],
    targets: [
        .target(name: "MobileNavigation", path: "FleetFrog/Navigation"),
        .testTarget(name: "MobileNavigationTests", dependencies: ["MobileNavigation"], path: "Tests")
    ]
)
