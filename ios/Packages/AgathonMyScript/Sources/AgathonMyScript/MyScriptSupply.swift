import AgathonKit
import AgathonLive
import Foundation
import Security

/// The app's MyScript reader, made when a board first wants it (docs/ONDEVICE-READER.md): nothing of it
/// is in the app but the SDK. The licence comes from the server (GET /api/live/ondevice-license, kept in
/// the Keychain, asked for again with the version kept each time the reader is made), the math2
/// recognition assets from Apple's On-Demand Resources (tag `myscript-math2`, not in the download), and
/// the engine is started before the reader is used. Until then, and whenever any of it fails, Mathpix
/// reads, and the kid sees nothing of it.
public enum MyScriptSupply {
    public static func reader(api: APIClient, store: OnDeviceLicenceStore = KeychainLicenceStore(),
                              assets: MyScriptAssets = .shared) -> PreparedOnDeviceReader {
        PreparedOnDeviceReader(name: "myscript") {
            let licence = try await OnDeviceLicensing.current(store: store) { have in try await OnDeviceLicensing.fetch(api, have: have) }
            let folder = try await assets.folder()
            let reader = MyScriptReader(certificate: licence.certificate, assets: folder)
            try await reader.start()
            MyScriptReader.log.notice("myscript: ready (licence \(licence.version, privacy: .public))")
            return reader
        }
    }
}

/// The math2 assets (about 14 MB), an On-Demand Resources tag: Apple hosts them beside the app, and they
/// download only when the reader is first wanted. The request is held for the app's life (the system may
/// purge the assets otherwise). A build that copied them into the bundle uses those.
public final class MyScriptAssets: @unchecked Sendable {
    public static let shared = MyScriptAssets()
    public static let tag = "myscript-math2"

    private let lock = NSLock()
    private var request: NSBundleResourceRequest?

    public init() {}

    public func folder(bundle: Bundle = .main) async throws -> URL {
        if let url = bundle.url(forResource: MyScriptReader.assetsFolder, withExtension: nil), MyScriptReader.hasAssets(url) { return url }
        let req: NSBundleResourceRequest = lock.withLock {
            if let request { return request }
            let r = NSBundleResourceRequest(tags: [Self.tag], bundle: bundle)
            r.loadingPriority = NSBundleResourceRequestLoadingPriorityUrgent
            request = r
            return r
        }
        if await !req.conditionallyBeginAccessingResources() {
            do {
                try await req.beginAccessingResources()
            } catch {
                lock.withLock { if request === req { request = nil } }
                throw MyScriptFailure(reason: "the recognition assets did not download: \(error.localizedDescription)")
            }
        }
        guard let url = req.bundle.url(forResource: MyScriptReader.assetsFolder, withExtension: nil), MyScriptReader.hasAssets(url) else {
            throw MyScriptFailure(reason: "the recognition assets are not in this build (scripts/ios-myscript-setup.sh)")
        }
        return url
    }
}

/// The licence in the Keychain (this device only, readable after the first unlock).
public struct KeychainLicenceStore: OnDeviceLicenceStore {
    let service: String
    let account = "licence"

    public init(service: String = "app.agathon.ios.myscript") {
        self.service = service
    }

    private var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account]
    }

    public func load() -> OnDeviceLicence? {
        var q = query
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: AnyObject?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return nil }
        return try? JSONDecoder().decode(OnDeviceLicence.self, from: data)
    }

    public func save(_ licence: OnDeviceLicence) {
        guard let data = try? JSONEncoder().encode(licence) else { return }
        SecItemDelete(query as CFDictionary)
        var q = query
        q[kSecValueData as String] = data
        q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(q as CFDictionary, nil)
        if status != errSecSuccess { MyScriptReader.log.error("myscript: the licence was not kept (\(status, privacy: .public))") }
    }
}
