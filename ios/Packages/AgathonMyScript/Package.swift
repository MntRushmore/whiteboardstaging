// swift-tools-version: 6.0
// AgathonMyScript: the iPad's on-device handwriting reader (docs/ONDEVICE-READER.md): MyScript iink's
// maths Recognizer (no editor, no rendering) behind AgathonLive's `OnDeviceMathReader`. The only place
// the SDK is imported. Its licence certificate and recognition assets are never in the repo (it is
// public): scripts/ios-myscript-setup.sh puts them in ios/Support/Secrets (gitignored) and the app's
// build copies them in when they are there. Without them the app runs as before (no reader).
import PackageDescription

let package = Package(
    name: "AgathonMyScript",
    platforms: [.iOS(.v17)],
    products: [
        .library(name: "AgathonMyScript", targets: ["AgathonMyScript"]),
    ],
    dependencies: [
        .package(path: "../AgathonLive"),
        .package(path: "../AgathonBrain"),
        // MyScript iink SDK 4.5.1 (a binary xcframework; https://github.com/MyScript/interactive-ink-packages-ios)
        .package(url: "https://github.com/MyScript/interactive-ink-packages-ios", exact: "4.5.1"),
    ],
    targets: [
        .target(
            name: "AgathonMyScript",
            dependencies: ["AgathonLive", .product(name: "libiink", package: "interactive-ink-packages-ios")],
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
