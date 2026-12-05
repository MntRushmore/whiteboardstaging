import AgathonKit
import Foundation

/// The check and solve streams' events (AgathonKit's typed SSE events).
public typealias LiveEventStream = AsyncThrowingStream<LiveEvent, Error>

/// The Live routes, as the loop calls them. `LiveAPIServices` is the app's (AgathonKit's API client:
/// the bearer token, the error shapes, SSE); tests pass a scripted fake.
public protocol LiveServices: Sendable {
    /// GET /api/live/recognize: which recognizer is in use (with `vision`, reads send a crop)
    func capabilities() async throws -> LiveCapabilities
    /// POST /api/live/recognize: one line's strokes → LaTeX (1 ink)
    func recognize(_ request: RecognizeRequest) async throws -> RecognizeResponse
    /// POST /api/live/reread: the second reader, one suspicious line (1 ink)
    func reread(_ request: RereadRequest) async throws -> RereadResponse
    /// POST /api/live/setup: a word problem's equations (2 ink)
    func setup(_ request: SetupRequest) async throws -> SetupResponse
    /// POST /api/live/check (SSE): `meta`, `annotation`*, `done` (3 ink)
    func check(_ request: CheckRequest) -> LiveEventStream
    /// POST /api/live/solve (SSE): `meta`, `step`*, `done` (10 ink)
    func solve(_ request: SolveRequest) -> LiveEventStream
    /// A read is coming soon (the kid's pen went down): get the reader ready — a direct session
    /// minted ahead of time, the connection open (`DirectReader.prepare`). Cheap; called often.
    func prepareReads()
    /// Reads are flat-priced right now (a live Mathpix strokes session): a read made on a guess,
    /// before the kid is surely done, costs no more money (`LiveLoop+ReadEarly`'s prefetch).
    var readsAreFlat: Bool { get }
}

public extension LiveServices {
    func prepareReads() {}
    var readsAreFlat: Bool { false }
}

/// The Live routes over AgathonKit: `APIClient` for the JSON routes, `LiveAPI` for the streams.
public final class LiveAPIServices: LiveServices {
    public let api: APIClient
    public let live: LiveAPI
    /// A read abandoned after this (the web's `recognizeTimeoutMs`); the server gives up a second sooner.
    public let recognizeTimeout: Duration
    /// The backend these routes belong to, when made from one: the loop's learning record saves as
    /// its signed-in student (`LiveLearning.connect(backend:)`).
    public let backend: AgathonBackend?
    /// Debug only (the UI tests, `-liveMisread "3x = 15=>3 \\times = 15"`): a read rewritten before the
    /// loop sees it, the second reader's too, so a misread can be shown on purpose. Nil in the app.
    public let misread: (from: String, to: String)?
    /// Fields every body carries besides its own (SAT mode's `sat_question_id`, docs/SAT-MODE.md); empty
    /// on an ordinary board.
    public let tag: LiveRequestTag
    /// Reads straight from Mathpix when the server allows it (docs/IPAD-SPEED.md); nil: always the route.
    public let direct: DirectReader?

    /// - Parameter direct: the reader straight to Mathpix; the app's boards pass the backend's shared
    ///   one (`DirectReader.shared(for:)`). Never used on an SAT page (its reads carry `sat_question_id`).
    public init(api: APIClient, live: LiveAPI, recognizeTimeout: Duration = .milliseconds(Int(LiveTiming.recognizeTimeoutMs)),
                backend: AgathonBackend? = nil, misread: (from: String, to: String)? = nil, tag: LiveRequestTag = LiveRequestTag(),
                direct: DirectReader? = nil) {
        self.api = api
        self.live = live
        self.recognizeTimeout = recognizeTimeout
        self.backend = backend
        self.misread = misread
        self.tag = tag
        self.direct = direct
    }

    @MainActor public convenience init(backend: AgathonBackend, misread: (from: String, to: String)? = nil, tag: LiveRequestTag = LiveRequestTag()) {
        self.init(api: backend.api, live: backend.live, backend: backend, misread: misread, tag: tag, direct: DirectReader.shared(for: backend.api))
    }

    static func flat(_ latex: String) -> String {
        latex.replacingOccurrences(of: #"\s+"#, with: "", options: .regularExpression)
    }

    func misreading(_ latex: String) -> String? {
        guard let m = misread, Self.flat(latex) == Self.flat(m.from) else { return nil }
        return m.to
    }

    public static let recognizePath = "/api/live/recognize"
    public static let rereadPath = "/api/live/reread"
    public static let setupPath = "/api/live/setup"

    public func capabilities() async throws -> LiveCapabilities {
        let api = self.api
        let caps = try await withDeadline(AIDeadline.capabilities) { try await api.get(Self.recognizePath, as: LiveCapabilities.self) }
        direct?.configure(caps.directReader)
        return caps
    }

    public func prepareReads() {
        direct?.prepare()
    }

    public var readsAreFlat: Bool { tag.satQuestionId == nil && (direct?.sessionLive ?? false) }

    /// One line read: straight from Mathpix on a live session (`DirectReader`), else — and whenever
    /// that read fails for any reason but the ink — through the route, as always. A line Mathpix
    /// could not make sense of is answered as the route answers it, so the loop's crop retry goes
    /// through the route's crop reader. Reads with a crop (the vision reader, the crop retry, the
    /// second opinion) always go through the route.
    public func recognize(_ request: RecognizeRequest) async throws -> RecognizeResponse {
        let api = self.api
        let body = tag.wrap(request)
        let plain = request.crop == nil && request.cropOnly != true && request.secondOpinion != true && tag.satQuestionId == nil
        let direct = plain ? self.direct : nil
        var res = try await Self.withTimeout(recognizeTimeout) {
            if let direct {
                do {
                    if let res = try await direct.read(request) { return res }
                } catch DirectReadError.unreadable {
                    throw DirectReader.unreadableFailure
                } catch is CancellationError {
                    throw CancellationError()
                } catch {
                    // a refused token, the network, a timeout, Mathpix's 5xx: the route reads it
                    DirectReader.log.notice("live: direct read failed (\(String(describing: error), privacy: .public)): through the route")
                }
                try Task.checkCancellation()
            }
            return try await api.post(Self.recognizePath, body: body, as: RecognizeResponse.self)
        }
        if let wrong = misreading(res.latex) { res.latex = wrong }
        return res
    }

    public func reread(_ request: RereadRequest) async throws -> RereadResponse {
        let api = self.api
        let body = tag.wrap(request)
        // the second reader holds its line "being read" (a check waits for it): never past its deadline
        var res = try await withDeadline(AIDeadline.reread) { try await api.post(Self.rereadPath, body: body, as: RereadResponse.self) }
        if let wrong = misreading(res.latex) { res.latex = wrong }
        return res
    }

    public func setup(_ request: SetupRequest) async throws -> SetupResponse {
        let api = self.api
        let body = tag.wrap(request)
        return try await withDeadline(AIDeadline.setup) { try await api.post(Self.setupPath, body: body, as: SetupResponse.self) }
    }

    public func check(_ request: CheckRequest) -> LiveEventStream {
        let live = self.live
        let body = tag.wrap(request)
        return Self.stream { try live.check(body) }
    }

    public func solve(_ request: SolveRequest) -> LiveEventStream {
        let live = self.live
        let body = tag.wrap(request)
        return Self.stream { try live.solve(body) }
    }

    /// The server's events as one stream; stopping the iteration (or cancelling its task) cancels
    /// the request.
    static func stream(_ open: @escaping @Sendable () throws -> ServerEvents<LiveEvent>) -> LiveEventStream {
        LiveEventStream { continuation in
            let task = Task {
                do {
                    for try await event in try open() {
                        continuation.yield(event)
                        if event.isTerminal { break }
                    }
                    continuation.finish()
                } catch is CancellationError {
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    /// `body`, or `APIError.timeout` after `limit` (AgathonKit's `withDeadline`).
    static func withTimeout<T: Sendable>(_ limit: Duration, _ body: @escaping @Sendable () async throws -> T) async throws -> T {
        try await withDeadline(limit, body)
    }
}
