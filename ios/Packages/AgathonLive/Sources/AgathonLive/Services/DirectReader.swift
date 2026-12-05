import AgathonKit
import Foundation
import os

/// POST /api/live/reader-token's answer (`ReaderTokenResponseSchema` in src/lib/live/contracts.ts).
public struct ReaderToken: Codable, Sendable, Equatable {
    public var provider: String
    /// Mathpix's `app_token` (sent as the `app_token` header)
    public var appToken: String
    /// Mathpix's `strokes_session_id` (in each read's body): the reads are billed as one session
    public var strokesSessionId: String
    /// where the reads go (Mathpix v3/strokes)
    public var url: String
    /// epoch ms: stop using it then (the server keeps a margin before Mathpix's own expiry)
    public var expiresAt: Double
    /// the body fields every read carries, as the server's own reads (privacy, no rotation)
    public var options: AgathonKit.JSONValue?
}

/// Why a read straight from Mathpix gave no reading.
enum DirectReadError: Error, Equatable {
    /// Mathpix answered and could not make sense of the ink (its `error` on a 200): the line's crop
    /// is the read that can still work, through the route, as with any read
    case unreadable
    /// the token was refused (expired, revoked): this read goes through the route
    case refused(Int)
    /// the network, a timeout or Mathpix's 5xx: this read goes through the route
    case failed(String)
}

/// The iPad reads its lines straight from Mathpix (docs/IPAD-SPEED.md).
///
/// Through `/api/live/recognize`, a read is the iPad → Cloudflare → Vercel → (Supabase: who is it,
/// the rate limit, the ink) → Mathpix and back: about 400 ms, of which Mathpix's own work is about
/// 185. Here the server mints a 5-minute Mathpix app token with a strokes session
/// (POST /api/live/reader-token, 5 ink a session) and every read goes straight to Mathpix with it.
/// Mathpix bills a session once however many lines it reads, so a read on a guess (reading a line
/// before the kid is surely done) costs nothing more while a session is live (`sessionLive`).
///
/// Never in the way: without a usable session (the server's flag off, a token not minted yet or
/// about to expire, Mathpix refusing it, two failed reads in a row, an SAT page) a read goes through
/// the route exactly as before, and a session is asked for meanwhile. A read Mathpix could not make
/// sense of is answered as the route answers it (`unreadable`, `needsCrop`), so the loop's crop retry
/// goes through the route's crop reader as before. One reader per API client (the app's backend):
/// boards share its session.
public final class DirectReader: @unchecked Sendable {
    static let log = Logger(subsystem: "app.agathon.ios", category: "live")
    public static let tokenPath = "/api/live/reader-token"
    /// a read straight from Mathpix gives up after this and goes through the route (Mathpix reads a
    /// line in 115–350 ms; the route keeps the rest of the read's 6 s)
    static let readTimeout: TimeInterval = 2.5
    /// the next session is minted this long before the current one ends (a read never waits for one)
    static let renewAheadMs = 45_000.0
    /// a token closer to its end than this is not used for a new read
    static let minLifeMs = 3_000.0
    /// the server said direct reads are off (or refused this account): ask again after this
    static let offBackoffMs = 10 * 60_000.0
    /// a mint that failed some other way: ask again after this
    static let failedBackoffMs = 30_000.0
    /// reads that failed in a row (network, Mathpix 5xx, a timeout) before the route takes them for a while
    static let maxFailures = 2
    static let failuresBackoffMs = 60_000.0
    /// no contact with Mathpix for this long: the next `prepare()` opens the connection again
    /// (Mathpix's CDN keeps an idle connection open 2 minutes and more; a new one costs ~70–90 ms)
    static let warmAfterMs = 60_000.0

    let api: APIClient
    let session: URLSession
    let now: @Sendable () -> Double
    private let lock = NSLock()
    private var enabled = false
    private var token: ReaderToken?
    private var minting: Task<Void, Never>?
    private var offUntil = -Double.infinity
    private var failures = 0
    private var lastContact = -Double.infinity

    /// - Parameter now: epoch ms (the token's `expiresAt` is one)
    public init(api: APIClient, session: URLSession = DirectReader.makeSession(), now: @escaping @Sendable () -> Double = { Date().timeIntervalSince1970 * 1000 }) {
        self.api = api
        self.session = session
        self.now = now
    }

    // MARK: - one per API client

    private static let registryLock = NSLock()
    nonisolated(unsafe) private static var registry: [ObjectIdentifier: DirectReader] = [:]

    /// The app's reader for this API client: every board on it shares the session.
    public static func shared(for api: APIClient) -> DirectReader {
        registryLock.withLock {
            if let r = registry[ObjectIdentifier(api)] { return r }
            let r = DirectReader(api: api)
            registry[ObjectIdentifier(api)] = r
            return r
        }
    }

    /// A session of its own for Mathpix: HTTP/2 to its CDN, nothing cached, a stalled read fails fast.
    public static func makeSession() -> URLSession {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = readTimeout
        configuration.timeoutIntervalForResource = 10
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.urlCache = nil
        configuration.waitsForConnectivity = false
        configuration.httpMaximumConnectionsPerHost = 4
        return URLSession(configuration: configuration)
    }

    // MARK: - the session

    /// The server's capabilities: whether direct reads are on (`directReader`). A session is minted
    /// at the next `prepare()` (the kid's pen going down), not now: a board opened and left unwritten
    /// costs no session.
    public func configure(_ directReader: String?) {
        let on = directReader == "mathpix-session"
        lock.withLock {
            enabled = on
            if !on { token = nil }
        }
    }

    public var isEnabled: Bool { lock.withLock { enabled } }

    /// A read can go straight to Mathpix now, on a flat-priced session: a read more costs nothing.
    public var sessionLive: Bool { lock.withLock { usable(now()) != nil } }

    private func usable(_ t: Double) -> ReaderToken? {
        guard enabled, failures < Self.maxFailures || t >= offUntil, let token, token.expiresAt - t > Self.minLifeMs else { return nil }
        return token
    }

    /// A read is coming soon (a pen-down, a board opened): a session minted, or renewed ahead of
    /// its end, and the connection to Mathpix open. Cheap to call often.
    public func prepare() {
        let t = now()
        let (mint, warm) = lock.withLock { () -> (Bool, Bool) in
            guard enabled, t >= offUntil || token != nil else { return (false, false) }
            let mint = minting == nil && t >= offUntil && (token.map { $0.expiresAt - t < Self.renewAheadMs } ?? true)
            let warm = token != nil && t - lastContact > Self.warmAfterMs
            if warm { lastContact = t }
            return (mint, warm)
        }
        if mint { startMint() }
        if warm { warmConnection() }
    }

    private func startMint() {
        let task = Task { [weak self] in
            guard let self else { return }
            await self.mint()
            self.lock.withLock { self.minting = nil }
        }
        lock.withLock {
            if minting == nil { minting = task } else { task.cancel() }
        }
    }

    /// Waits for a session being minted (tests and the bench).
    func settle() async {
        let task = lock.withLock { minting }
        await task?.value
    }

    private func mint() async {
        do {
            let (data, _) = try await api.perform(.post, Self.tokenPath)
            let fresh = try JSONDecoder().decode(ReaderToken.self, from: data)
            guard fresh.provider == "mathpix", URL(string: fresh.url) != nil else { throw APIError.invalidResponse("reader token") }
            let first = lock.withLock { () -> Bool in
                let first = token == nil
                token = fresh
                failures = 0
                offUntil = -Double.infinity
                return first
            }
            Self.log.notice("live: direct reader session ready")
            if first { warmConnection() }
        } catch {
            let t = now()
            var wait = Self.failedBackoffMs
            if case .http(let f)? = error as? APIError {
                // off on the server, an account it is not for, no ink (the route says so to the loop), a limit
                if f.code == "direct_reader_off" || f.status == 403 || f.isOutOfInk { wait = Self.offBackoffMs }
                if f.isRateLimited { wait = max(Double(f.retryAfterMs ?? 60_000), Self.failedBackoffMs) }
            }
            lock.withLock { offUntil = t + wait }
            Self.log.notice("live: direct reader session not minted: \(String(describing: error), privacy: .public)")
        }
    }

    /// Opens the connection to Mathpix ahead of a read (DNS, TCP, TLS: ~70–90 ms saved on the first
    /// read). A HEAD with no credentials: Mathpix answers it at once and charges nothing.
    private func warmConnection() {
        guard let url = lock.withLock({ token.flatMap { URL(string: $0.url) } }) else { return }
        var request = URLRequest(url: url)
        request.httpMethod = "HEAD"
        let session = self.session
        Task.detached(priority: .utility) { _ = try? await session.data(for: request) }
    }

    // MARK: - a read

    /// One line's strokes read straight from Mathpix. nil: no usable session now (the caller reads
    /// through the route; a session is asked for meanwhile).
    func read(_ request: RecognizeRequest) async throws -> RecognizeResponse? {
        let started = now()
        guard let token = lock.withLock({ usable(started) }), let url = URL(string: token.url) else {
            prepare()
            return nil
        }
        var body: [String: AgathonKit.JSONValue] = token.options?.objectValue ?? [:]
        body["strokes"] = .object(["strokes": .object([
            "x": .array(request.strokes.x.map { .array($0.map(AgathonKit.JSONValue.number)) }),
            "y": .array(request.strokes.y.map { .array($0.map(AgathonKit.JSONValue.number)) }),
        ])])
        body["strokes_session_id"] = .string(token.strokesSessionId)
        var urlRequest = URLRequest(url: url, timeoutInterval: Self.readTimeout)
        urlRequest.httpMethod = "POST"
        urlRequest.setValue("application/json", forHTTPHeaderField: "Content-Type")
        urlRequest.setValue(token.appToken, forHTTPHeaderField: "app_token")
        urlRequest.httpBody = try JSONEncoder().encode(AgathonKit.JSONValue.object(body))
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: urlRequest)
        } catch {
            if Task.isCancelled || (error as? URLError)?.code == .cancelled { throw CancellationError() }
            noteFailure()
            throw DirectReadError.failed(String(describing: (error as? URLError)?.code ?? .unknown))
        }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        lock.withLock { lastContact = now() }
        if status == 401 || status == 403 {
            // expired or revoked: a fresh session for the next read
            lock.withLock { if self.token == token { self.token = nil } }
            prepare()
            throw DirectReadError.refused(status)
        }
        guard (200 ..< 300).contains(status), let json = AgathonKit.JSONValue.parse(data) else {
            noteFailure()
            throw DirectReadError.failed("HTTP \(status)")
        }
        lock.withLock { failures = 0 }
        let res = try Self.response(json, ms: now() - started)
        return res
    }

    private func noteFailure() {
        let t = now()
        lock.withLock {
            failures += 1
            if failures >= Self.maxFailures { offUntil = t + Self.failuresBackoffMs }
        }
    }

    /// Mathpix's v3/strokes answer as the route's (`recognizeStrokes` in src/lib/server/mathpix.ts):
    /// `latex_styled`, else `latex`, else `text` without its math delimiters; `confidence`, else
    /// `confidence_rate`, clamped to 0…1. An `error` is Mathpix saying it could not read the ink.
    static func response(_ json: AgathonKit.JSONValue, ms: Double) throws -> RecognizeResponse {
        if let error = json["error"]?.stringValue, !error.isEmpty {
            let id = json["error_info"]?["id"]?.stringValue ?? ""
            // a credential problem on a 200 (as the route checks): the route takes this read
            if "\(error) \(id)".range(of: "credential|unauthorized|forbidden|api_key|app_key|app_id|app_token", options: [.regularExpression, .caseInsensitive]) != nil {
                throw DirectReadError.refused(200)
            }
            throw DirectReadError.unreadable
        }
        func trimmed(_ key: String) -> String { json[key]?.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "" }
        let text = stripMathDelimiters(json["text"]?.stringValue ?? "")
        var latex = trimmed("latex_styled")
        if latex.isEmpty { latex = trimmed("latex") }
        if latex.isEmpty { latex = text }
        let confidence = min(1, max(0, json["confidence"]?.doubleValue ?? json["confidence_rate"]?.doubleValue ?? 0))
        return RecognizeResponse(latex: latex, text: text.isEmpty ? latex : text, kind: "math", confidence: confidence.isFinite ? confidence : 0, provider: "mathpix", ms: ms)
    }

    /// `\( … \)` / `\[ … \]` taken off Mathpix's `text` (the route's `stripMathDelimiters`).
    static func stripMathDelimiters(_ s: String) -> String {
        var t = s.trimmingCharacters(in: .whitespacesAndNewlines)
        for (open, close) in [("\\(", "\\)"), ("\\[", "\\]")] {
            if t.hasPrefix(open) { t.removeFirst(open.count) }
            if t.hasSuffix(close) { t.removeLast(close.count) }
        }
        return t.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// The route's answer for ink Mathpix could not read (`recognizer_failed` with `unreadable` and
    /// `needsCrop`): the loop sends the line's crop through the route once, as it does today.
    static let unreadableFailure = APIError.http(HTTPFailure(
        status: 503, code: "recognizer_failed", message: "Couldn't read this line right now.",
        body: .object(["error": .string("recognizer_failed"), "unreadable": .bool(true), "needsCrop": .bool(true), "provider": .null])))
}
