import AgathonBrain
import AgathonKit
import Foundation
import Testing
@testable import AgathonLive

/// Mathpix as a URLProtocol: what the direct reader sent, and the answers it gets.
final class StubMathpix: URLProtocol, @unchecked Sendable {
    struct Sent {
        var method: String
        var headers: [String: String]
        var body: AgathonKit.JSONValue?
    }

    private static let lock = NSLock()
    nonisolated(unsafe) private static var replies: [(Int, String)] = []
    nonisolated(unsafe) private static var _sent: [Sent] = []

    static func reset(_ answers: [(Int, String)]) {
        lock.withLock {
            replies = answers
            _sent = []
        }
    }

    /// the reads (POSTs), not the connection's warm-up (HEAD)
    static var reads: [Sent] { lock.withLock { _sent.filter { $0.method == "POST" } } }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        var data = request.httpBody
        if data == nil, let stream = request.httpBodyStream {
            stream.open()
            var buffer = Data()
            var chunk = [UInt8](repeating: 0, count: 4096)
            while stream.hasBytesAvailable {
                let n = stream.read(&chunk, maxLength: chunk.count)
                if n <= 0 { break }
                buffer.append(chunk, count: n)
            }
            stream.close()
            data = buffer
        }
        let method = request.httpMethod ?? "GET"
        let reply = Self.lock.withLock { () -> (Int, String) in
            Self._sent.append(Sent(method: method, headers: request.allHTTPHeaderFields ?? [:], body: data.flatMap { AgathonKit.JSONValue.parse($0) }))
            if method == "HEAD" { return (405, "") }
            return Self.replies.isEmpty ? (500, "{}") : Self.replies.removeFirst()
        }
        let response = HTTPURLResponse(url: request.url!, statusCode: reply.0, httpVersion: "HTTP/2", headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(reply.1.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}

    static func session() -> URLSession {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [StubMathpix.self]
        return URLSession(configuration: configuration)
    }
}

/// The iPad's direct reads (docs/IPAD-SPEED.md): Mathpix's answer as the route's, a session from the
/// server, and the route whenever the direct read can't be had.
@Suite(.serialized)
struct DirectReaderTests {
    static let token = #"{"provider":"mathpix","appToken":"tok_1","strokesSessionId":"sess_1","url":"https://api.mathpix.com/v3/strokes","expiresAt":"#
        + "\(Date().timeIntervalSince1970 * 1000 + 280_000)"
        + #","options":{"formats":["latex_styled","text"],"auto_rotate_confidence_threshold":1,"metadata":{"improve_mathpix":false}}}"#
    static let routeRead = #"{"latex":"2 x=8","text":"2 x=8","kind":"math","confidence":0.9,"provider":"mathpix","ms":400}"#
    static let caps = #"{"recognizer":"mathpix","liveEnabled":true,"directReader":"mathpix-session"}"#

    func services(caps: String = Self.caps, mint: (Int, String)? = (200, Self.token), sat: String? = nil) async -> (LiveAPIServices, ScriptedTransport, DirectReader) {
        let transport = ScriptedTransport()
        transport.json["/api/live/recognize"] = (200, Self.routeRead)
        if let mint { transport.json[DirectReader.tokenPath] = mint }
        let api = APIClient(baseURL: URL(string: "https://example.test")!, transport: transport, token: { "token" })
        let direct = DirectReader(api: api, session: StubMathpix.session())
        let tag = LiveRequestTag(satQuestionId: sat)
        let services = LiveAPIServices(api: api, live: LiveAPI(sse: SSEClient(api: api)), tag: tag, direct: direct)
        // GET /api/live/recognize answers the capabilities too (the scripted transport keys on the path)
        transport.json["/api/live/recognize"] = (200, caps)
        _ = try? await services.capabilities()
        // the kid's pen goes down: the session is minted
        services.prepareReads()
        await direct.settle()
        transport.json["/api/live/recognize"] = (200, Self.routeRead)
        return (services, transport, direct)
    }

    static let request = RecognizeRequest(boardId: "b", lineId: "l", payload: try! JSONDecoder().decode(
        RecognizerPayload.self, from: Data(#"{"strokes":{"x":[[1,2,3]],"y":[[4,5,6]]},"bounds":{"w":10,"h":10},"hash":"h","points":3}"#.utf8)))

    /// POSTs to the route (its path also answered the one capabilities GET of `services()`)
    func routeCalls(_ t: ScriptedTransport) -> Int { t.paths.filter { $0 == "/api/live/recognize" }.count - 1 }

    @Test func mathpixsAnswerReadsAsTheRoutes() throws {
        let styled = try DirectReader.response(.object(["latex_styled": .string(" 2 x=8 "), "text": .string("\\( 2 x=8 \\)"), "confidence": .number(0.97)]), ms: 180)
        #expect(styled.latex == "2 x=8" && styled.text == "2 x=8" && styled.confidence == 0.97 && styled.provider == "mathpix" && styled.ms == 180)
        let textOnly = try DirectReader.response(.object(["text": .string("\\[ x=4 \\]"), "confidence_rate": .number(1.4)]), ms: 0)
        #expect(textOnly.latex == "x=4" && textOnly.confidence == 1, "text unwrapped; confidence_rate clamped")
        #expect(throws: DirectReadError.unreadable) { try DirectReader.response(.object(["error": .string("No content found"), "error_info": .object(["id": .string("strokes_no_content")])]), ms: 0) }
        #expect(throws: DirectReadError.refused(200)) { try DirectReader.response(.object(["error": .string("Invalid credentials")]), ms: 0) }
        let unreadable = LiveFailure.from(DirectReader.unreadableFailure)
        #expect(unreadable == .unreadable && RecognizerHints(DirectReader.unreadableFailure).needsCrop, "the loop's crop retry, as for the route's answer")
    }

    @Test func aLiveSessionReadsStraightFromMathpixWithTheServersOptions() async throws {
        StubMathpix.reset([(200, #"{"latex_styled":"2 x=8","text":"\\( 2 x=8 \\)","confidence":0.99}"#)])
        let (services, transport, direct) = await services()
        #expect(direct.sessionLive && services.readsAreFlat)
        let res = try await services.recognize(Self.request)
        #expect(res.latex == "2 x=8" && res.confidence == 0.99)
        #expect(routeCalls(transport) == 0, "the route is not asked")
        let sent = try #require(StubMathpix.reads.first)
        #expect(sent.headers["app_token"] == "tok_1")
        #expect(sent.headers["app_id"] == nil && sent.headers["app_key"] == nil, "no key on the iPad")
        #expect(sent.body?["strokes_session_id"]?.stringValue == "sess_1")
        #expect(sent.body?["metadata"]?["improve_mathpix"]?.boolValue == false)
        #expect(sent.body?["auto_rotate_confidence_threshold"]?.doubleValue == 1)
        #expect(sent.body?["strokes"]?["strokes"]?["x"] == .array([.array([.number(1), .number(2), .number(3)])]))
    }

    @Test func aFailedDirectReadIsReadThroughTheRoute() async throws {
        StubMathpix.reset([(502, "{}")])
        let (services, transport, _) = await services()
        let res = try await services.recognize(Self.request)
        #expect(res.latex == "2 x=8" && res.ms == 400, "the route's read")
        #expect(StubMathpix.reads.count == 1 && routeCalls(transport) == 1)
    }

    @Test func twoFailuresInARowSendReadsThroughTheRouteForAWhile() async throws {
        StubMathpix.reset([(502, "{}"), (502, "{}"), (200, #"{"latex_styled":"x=4"}"#)])
        let (services, transport, direct) = await services()
        _ = try await services.recognize(Self.request)
        _ = try await services.recognize(Self.request)
        #expect(!direct.sessionLive, "two in a row: the route for a minute")
        _ = try await services.recognize(Self.request)
        #expect(StubMathpix.reads.count == 2 && routeCalls(transport) == 3)
    }

    @Test func inkMathpixCannotReadIsTheRoutesUnreadable() async throws {
        StubMathpix.reset([(200, #"{"error":"No content found","error_info":{"id":"strokes_no_content"}}"#)])
        let (services, transport, _) = await services()
        await #expect(throws: APIError.self) { _ = try await services.recognize(Self.request) }
        #expect(routeCalls(transport) == 0, "not read twice: the loop's crop retry goes through the route")
    }

    @Test func aRefusedTokenGoesThroughTheRouteAndIsMintedAgain() async throws {
        StubMathpix.reset([(401, #"{"error":"Invalid credentials"}"#)])
        let (services, transport, direct) = await services()
        let res = try await services.recognize(Self.request)
        #expect(res.ms == 400 && routeCalls(transport) == 1)
        await direct.settle()
        #expect(transport.paths.filter { $0 == DirectReader.tokenPath }.count == 2, "a fresh session asked for")
    }

    @Test func offOnTheServerEveryReadGoesThroughTheRoute() async throws {
        StubMathpix.reset([])
        let (services, transport, direct) = await services(caps: #"{"recognizer":"mathpix","liveEnabled":true}"#)
        #expect(!direct.isEnabled && !services.readsAreFlat)
        _ = try await services.recognize(Self.request)
        #expect(StubMathpix.reads.isEmpty && routeCalls(transport) == 1)
        #expect(!transport.paths.contains(DirectReader.tokenPath), "no session asked for")
    }

    @Test func aBoardOpenedAndLeftUnwrittenMintsNoSession() async throws {
        let transport = ScriptedTransport()
        transport.json["/api/live/recognize"] = (200, Self.caps)
        transport.json[DirectReader.tokenPath] = (200, Self.token)
        let api = APIClient(baseURL: URL(string: "https://example.test")!, transport: transport, token: { "token" })
        let direct = DirectReader(api: api, session: StubMathpix.session())
        let services = LiveAPIServices(api: api, live: LiveAPI(sse: SSEClient(api: api)), direct: direct)
        _ = try await services.capabilities()
        await direct.settle()
        #expect(direct.isEnabled && !direct.sessionLive)
        #expect(!transport.paths.contains(DirectReader.tokenPath), "minted at the first pen-down, not at the board's open")
    }

    @Test func aMintTheServerRefusesIsNotAskedAgainAtEveryPenDown() async throws {
        StubMathpix.reset([])
        let (services, transport, direct) = await services(mint: (503, #"{"error":"direct_reader_off","message":"off"}"#))
        #expect(!services.readsAreFlat)
        for _ in 0..<5 { services.prepareReads() }
        await direct.settle()
        _ = try await services.recognize(Self.request)
        #expect(transport.paths.filter { $0 == DirectReader.tokenPath }.count == 1)
        #expect(routeCalls(transport) == 1)
    }

    @Test func anSATPageAlwaysReadsThroughTheRoute() async throws {
        StubMathpix.reset([(200, #"{"latex_styled":"x=4"}"#)])
        let (services, transport, _) = await services(sat: "sat-math-0001")
        #expect(!services.readsAreFlat)
        _ = try await services.recognize(Self.request)
        #expect(StubMathpix.reads.isEmpty && routeCalls(transport) == 1)
    }

    @Test func aReadWithACropGoesThroughTheRoute() async throws {
        StubMathpix.reset([(200, #"{"latex_styled":"x=4"}"#)])
        let (services, transport, _) = await services()
        var request = Self.request
        request.crop = "data:image/jpeg;base64,AAAA"
        request.cropOnly = true
        _ = try await services.recognize(request)
        #expect(StubMathpix.reads.isEmpty && routeCalls(transport) == 1)
    }
}
