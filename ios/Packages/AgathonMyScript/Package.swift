// swift-tools-version: 6.0
// AgathonMyScript: the iPad's on-device handwriting reader (docs/ONDEVICE-READER.md): MyScript iink's
// maths Recognizer (no editor, no rendering) behind AgathonLive's `OnDeviceMathReader`. The only place
// the SDK is imported. Its licence comes from the server at run time (never in the app or the repo) and
// its recognition assets from On-Demand Resources (scripts/ios-myscript-setup.sh fills the gitignored
// ios/Support/Secrets the build tags them from). Without them the app runs as before (no reader).
import PackageDescription

let package = Package(
    name: "AgathonMyScript",
    platforms: [.iOS(.v17)],
    products: [
        .library(name: "AgathonMyScript", targets: ["AgathonMyScript"]),
    ],
    dependencies: [
        .package(path: "../AgathonLive"),
        .package(path: "../AgathonKit"),
        .package(path: "../AgathonBrain"),
        // MyScript iink SDK 4.5.1 (a binary xcframework; https://github.com/MyScript/interactive-ink-packages-ios)
        .package(url: "https://github.com/MyScript/interactive-ink-packages-ios", exact: "4.5.1"),
    ],
    targets: [
        .target(
            name: "AgathonMyScript",
            dependencies: ["AgathonLive", "AgathonKit", .product(name: "libiink", package: "interactive-ink-packages-ios")],
            path: "Sources/AgathonMyScript"
        ),
        .testTarget(
            name: "AgathonMyScriptTests",
            dependencies: ["AgathonMyScript", "AgathonLive", "AgathonBrain"],
            path: "Tests/AgathonMyScriptTests"
        ),
    ],
    swiftLanguageModes: [.v5]
)
