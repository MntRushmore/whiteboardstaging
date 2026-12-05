import AgathonKit
import Foundation

/// The on-device reader's licence, delivered at run time (GET /api/live/ondevice-license; never in the
/// app, so the production licence arrives with the switch and no app update). Kept on the iPad (the
/// app's store is the Keychain) and asked for again each time the reader is made, with the version
/// kept: the server answers `unchanged`, or the new licence.
public struct OnDeviceLicence: Codable, Equatable, Sendable {
    /// the first 16 hex of the certificate's SHA-256 (the server's)
    public var version: String
    public var certificate: Data

    public init(version: String, certificate: Data) {
        self.version = version
        self.certificate = certificate
    }
}

/// GET /api/live/ondevice-license's answer.
public struct OnDeviceLicenseResponse: Decodable, Equatable, Sendable {
    public var reader: String
    public var mode: String
    public var version: String
    /// base64; absent when `unchanged`
    public var certificate: String?
    public var unchanged: Bool?

    public init(reader: String = "myscript", mode: String, version: String, certificate: String? = nil, unchanged: Bool? = nil) {
        self.reader = reader
        self.mode = mode
        self.version = version
        self.certificate = certificate
        self.unchanged = unchanged
    }
}

/// Where the licence is kept between launches.
public protocol OnDeviceLicenceStore: Sendable {
    func load() -> OnDeviceLicence?
    func save(_ licence: OnDeviceLicence)
}

public enum OnDeviceLicensing {
    public static let path = "/api/live/ondevice-license"

    /// The route, over the app's API client.
    public static func fetch(_ api: APIClient, have: String?) async throws -> OnDeviceLicenseResponse {
        try await api.get(path, query: have.map { [URLQueryItem(name: "have", value: $0)] } ?? [], as: OnDeviceLicenseResponse.self)
    }

    public enum Refusal: Error, Equatable {
        /// the server's switch is off for this user (404), or it has no licence (503), and none is kept
        case notOffered
    }

    /// The licence to run with: the server's (kept when new), or the one kept when the server cannot be
    /// reached. The server saying no (404: the switch is off and the user is not an admin; 503: no
    /// licence there) is no licence, whatever is kept.
    public static func current(store: OnDeviceLicenceStore,
                               fetch: @Sendable (_ have: String?) async throws -> OnDeviceLicenseResponse) async throws -> OnDeviceLicence {
        let kept = store.load()
        let res: OnDeviceLicenseResponse
        do {
            res = try await fetch(kept?.version)
        } catch let APIError.http(failure) where failure.status == 404 || failure.status == 503 {
            throw Refusal.notOffered
        } catch {
            // offline, a hiccup: the licence kept (MyScript's own grace period covers the rest)
            if let kept { return kept }
            throw error
        }
        if res.unchanged == true, let kept, kept.version == res.version { return kept }
        guard let b64 = res.certificate, let data = Data(base64Encoded: b64), !data.isEmpty else {
            if let kept { return kept }
            throw Refusal.notOffered
        }
        let fresh = OnDeviceLicence(version: res.version, certificate: data)
        if fresh != kept { store.save(fresh) }
        return fresh
    }
}
