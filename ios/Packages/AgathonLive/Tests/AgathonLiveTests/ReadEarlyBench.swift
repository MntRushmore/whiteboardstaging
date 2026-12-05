import AgathonBoard
import AgathonBrain
import AgathonKit
import Foundation
import QuartzCore
import Testing
@testable import AgathonLive

/// The timing bench for reading early: the loop on the real clock (`MainScheduler`), the four fixture
/// hands replayed at a kid's pace (`KidPace`, per stroke: pen down, draw, pen up, pause), the
/// recognizer a fake. Three right chains per hand (12 chains, 36 lines, 24 ticks) per configuration,
/// all at once. Two networks (docs/IPAD-SPEED.md): `proxied`, through /api/live/recognize, 400 ± 60 ms
/// (the round trip the tutor lane measured); `direct`, straight to Mathpix with a session token, as
/// measured from the Mac on 2026-12-05 (24 real v3/strokes reads: p50 181–194, p90 288–290, min 114 ms):
/// log-normal, median 185 ms, p90 290. `flat`: the reads are flat-priced (a live session), so the loop
/// reads on a guess (`EarlyTrigger.prefetch`, `.ahead`).
///
/// Off by default (a few minutes of real time):
///
///     TEST_RUNNER_LIVE_BENCH=1 xcodebuild test-without-building -scheme AgathonLive \
///       -only-testing:AgathonLiveTests/ReadEarlyBench -destination …
///
/// Prints one `BENCH` line per configuration: pen-up → tick (median, p90), pen-up → read, recognize
/// calls per line, early reads started / used / stopped, and lines that ended wrong (must be 0).
@MainActor
@Suite(.serialized, .enabled(if: ProcessInfo.processInfo.environment["LIVE_BENCH"] == "1"))
struct ReadEarlyBench {
    enum Network: String {
        case proxied, direct
    }

    struct Config {
        var name: String
        var pace: KidPace
        var early: Bool
        var hover = false
        var delay: Double?
        /// hold lines that stop part-way (`LiveLoop.holdsUnfinished`); off: every pause reads the half line
        var hold = true
        var network = Network.proxied
        /// reads are flat-priced: the loop reads on a guess
        var flat = false
        /// the guess's wait after a pen-up (nil: `LiveTiming.prefetchMs`)
        var prefetch: Double?
    }

    struct ChainResult {
        var markMs: [Double] = []
        var readMs: [Double] = []
        /// the read in → the tick (the engine, the render)
        var afterReadMs: [Double] = []
        var calls = 0
        var lines = 0
        var early = 0
        var used = 0
        var cancelled = 0
        var flushes = 0
        var guessed = 0
        var takenBack = 0
        var wrong = 0
        var realReads: [String] = []
    }

    static let chains = [["2x + 3 = 11", "2x = 8", "x = 4"], ["3x - 5 = 10", "3x = 15", "x = 5"], ["5x + 2 = 17", "5x = 15", "x = 3"]]
    static let hands = ["clean", "slanted", "steep", "messy"]
    static let brains: [Brain] = [TestBrain.shared, Brain(), Brain(), Brain()]

    @Test func readingEarly() async throws {
        for b in Self.brains { _ = try await b.load() }
        var configs: [Config] = []
        let only = ProcessInfo.processInfo.environment["LIVE_BENCH_ONLY"]
        for pace in [KidPace.typical, .brisk, .slow] {
            // before (1.0): through the route
            configs.append(Config(name: "gate only", pace: pace, early: false))
            configs.append(Config(name: "early", pace: pace, early: true))
            configs.append(Config(name: "early + hover", pace: pace, early: true, hover: true))
            // the hop gone (direct reads, priced per read: no guesses)
            configs.append(Config(name: "direct, early", pace: pace, early: true, network: .direct))
            configs.append(Config(name: "direct, early + hover", pace: pace, early: true, hover: true, network: .direct))
            // direct on a flat-priced session: read on a guess, land the mark when safe
            configs.append(Config(name: "direct+session", pace: pace, early: true, network: .direct, flat: true))
            configs.append(Config(name: "direct+session + hover", pace: pace, early: true, hover: true, network: .direct, flat: true))
        }
        for p in [60.0, 150.0] { // the default guesses at once (LiveTiming.prefetchMs = 0)
            configs.append(Config(name: "direct+session, guess at \(Int(p)) ms", pace: .typical, early: true, network: .direct, flat: true, prefetch: p))
            configs.append(Config(name: "direct+session + hover, guess at \(Int(p)) ms", pace: .typical, early: true, hover: true, network: .direct, flat: true, prefetch: p))
        }
        if let only { configs = configs.filter { $0.name.contains(only) } }
        for config in configs {
            let results = await withTaskGroup(of: ChainResult.self) { group in
                var i = 0
                for (h, hand) in Self.hands.enumerated() {
                    for (c, chain) in Self.chains.enumerated() {
                        let brain = Self.brains[i % Self.brains.count]
                        let seed = UInt64(1_000 + h * 10 + c)
                        group.addTask { @MainActor in await self.play(chain, hand: hand, config: config, brain: brain, seed: seed) }
                        i += 1
                    }
                }
                var all: [ChainResult] = []
                for await r in group { all.append(r) }
                return all
            }
            report(config, results)
        }
    }

    func report(_ config: Config, _ rs: [ChainResult]) {
        let marks = rs.flatMap(\.markMs), reads = rs.flatMap(\.readMs)
        let lines = rs.reduce(0) { $0 + $1.lines }, calls = rs.reduce(0) { $0 + $1.calls }
        func pct(_ xs: [Double], _ p: Double) -> String {
            guard !xs.isEmpty else { return "–" }
            let s = xs.sorted()
            return String(format: "%.0f", s[min(s.count - 1, Int((p * Double(s.count)).rounded(.up)) - 1)])
        }
        let sum = { (k: KeyPath<ChainResult, Int>) in rs.reduce(0) { $0 + $1[keyPath: k] } }
        let afterRead = rs.flatMap(\.afterReadMs)
        print("BENCH pace=\(config.pace.name) config=\"\(config.name)\" tick_p50=\(pct(marks, 0.5)) tick_p90=\(pct(marks, 0.9)) (n=\(marks.count)) "
              + "read_p50=\(pct(reads, 0.5)) read_p90=\(pct(reads, 0.9)) (n=\(reads.count)) read_to_tick_p50=\(pct(afterRead, 0.5)) calls_per_line=\(String(format: "%.3f", Double(calls) / Double(max(lines, 1)))) "
              + "calls=\(calls) lines=\(lines) early=\(sum(\.early)) guessed=\(sum(\.guessed)) used=\(sum(\.used)) stopped=\(sum(\.cancelled)) flushes=\(sum(\.flushes)) "
              + "ticks_taken_back=\(sum(\.takenBack)) wrong=\(sum(\.wrong))")
    }

    // MARK: - one chain

    /// - Parameter real: the real Live routes (the local stack): no fake, no registered reads
    /// - Parameter guesses: with `real`, read on a guess when its reader is flat-priced (`prefetchesWhenFlat`)
    func play(_ chain: [String], hand: String, config: Config, brain: Brain, seed: UInt64, real: LiveServices? = nil, guesses: Bool = true) async -> ChainResult {
        let board = TestBoard()
        let fake = FakeServices()
        let loop = LiveLoop(board: board, boardId: "ipad-fast-bench", services: real ?? fake,
                            settings: LiveSettings(enabled: true, mode: .feedback, auto: true, checking: .asIGo), brain: brain,
                            background: TestBrain.background, scheduler: MainScheduler(), connectivity: ManualConnectivity())
        loop.readsEarly = config.early
        loop.holdsUnfinished = config.hold
        loop.earlyDelayOverride = config.delay
        loop.prefetchDelayOverride = config.prefetch
        loop.prefetchesWhenFlat = real == nil || guesses
        fake.flatReads = config.flat
        let origins = chain.indices.map { Vec2(200, 120 + Double($0) * 110) }
        if real == nil {
            await registerPrefixes(chain, hand: hand, origins: origins, services: fake, brain: brain)
            let dice = LatencyDice(seed: seed &* 7_919, network: config.network)
            fake.readLatency = { dice.next() }
        }
        loop.start()
        await loop.waitUntilIdle(timeout: .seconds(10))

        var rng = SplitMix(seed: seed)
        var result = ChainResult()
        var lastStrokes: [(id: String, mark: Bool)] = []
        for (i, latex) in chain.enumerated() {
            let strokes = KidHands.strokes(latex, hand: hand, at: origins[i])
            let steps = config.pace.steps(strokes, rng: &rng)
            for (pts, step) in zip(strokes, steps) {
                if step.pauseMs > 0 {
                    // hovering where the next stroke starts: over the line
                    if config.hover, let p = pts.first { board.onHover?(AgathonBrain.Point(x: p.x, y: p.y)) }
                    await Self.sleep(step.pauseMs)
                }
                board.onHover?(nil)
                board.isPenDown = true
                board.onPen?(true)
                await Self.sleep(step.drawMs)
                board.isPenDown = false
                let id = board.kidWrites([pts])
                board.onPen?(false)
                if pts == strokes.last { lastStrokes.append((id.first?.rawValue ?? "", i > 0)) }
            }
            let pause = config.pace.lineBreak(&rng)
            if config.hover, let end = strokes.last?.last {
                // the pen floats down to where the next line starts
                let next = Vec2(origins[0].x, origins[i].y + 110 + 20)
                Task { @MainActor in
                    await Self.sleep(40)
                    for k in 1...20 {
                        let p = end.lerp(next, Double(k) / 20)
                        board.onHover?(AgathonBrain.Point(x: p.x, y: p.y))
                        await Self.sleep(16)
                    }
                }
            }
            await Self.sleep(pause)
        }
        await Self.sleep(1_500)
        await loop.waitUntilIdle(timeout: .seconds(10))
        let m = loop.metrics
        for (id, mark) in lastStrokes {
            if let read = m.readAfterPenUp[id] { result.readMs.append(read) }
            if mark, let ms = m.markAfterPenUp[id] {
                result.markMs.append(ms)
                if let read = m.readAfterPenUp[id] { result.afterReadMs.append(ms - read) }
            }
        }
        result.calls = m.calls["recognize"] ?? 0
        result.lines = chain.count
        result.early = m.readsEarly
        result.used = m.readsEarlyUsed
        result.cancelled = m.readsEarlyCancelled
        result.flushes = m.earlyFlushes
        result.guessed = m.readsGuessed
        result.takenBack = m.ticksTakenBack
        // every line read whole, every step after the first ticked (a real reader may read a line its own way)
        // (spaces aside: Mathpix writes `2 x+3=11` for the chain's `2x + 3 = 11`)
        let bare = { (s: String) in s.replacingOccurrences(of: " ", with: "") }
        let reads = Set(loop.lines.values.map { bare($0.latex) })
        let ticked = { (step: String) -> Bool in
            guard let line = board.lineRecords.first(where: { bare($0.latex) == bare(step) }) else { return false }
            return board.marks.first { $0.target == line.id }?.kind == .tick
        }
        result.wrong = chain.filter { !reads.contains(bare($0)) }.count + chain.dropFirst().filter { !ticked($0) }.count
        result.realReads = loop.lines.values.sorted { $0.row < $1.row }.map(\.latex)
        loop.stop()
        return result
    }

    /// Every stroke-prefix of every line is read as the matching start of its LaTeX: a line read
    /// half-written reads as half a line, as Mathpix would.
    func registerPrefixes(_ chain: [String], hand: String, origins: [Vec2], services: FakeServices, brain: Brain) async {
        let scratch = TestBoard()
        for (i, latex) in chain.enumerated() {
            let ids = scratch.kidWrites(KidHands.strokes(latex, hand: hand, at: origins[i]))
            let all = scratch.store.kidStrokes(on: scratch.currentScreenID)
            let chars = Array(latex)
            for k in 1...ids.count {
                let set = Set(ids.prefix(k).map(\.rawValue))
                let cut = Int((Double(chars.count) * Double(k) / Double(ids.count)).rounded())
                let read = String(chars.prefix(cut)).trimmingCharacters(in: .whitespaces)
                if let payload = try? await brain.recognizerPayload(all.filter { set.contains($0.id) }) {
                    services.register(payload, as: RecognizeResponse(latex: read, confidence: 0.995))
                }
            }
        }
    }

    static func sleep(_ ms: Double) async {
        try? await Task.sleep(nanoseconds: UInt64(max(0, ms) * 1_000_000))
    }
}

/// The fake network's round trip, seeded. `proxied` (through the route): 400 ± 60 ms (normal, kept
/// within 250–650). `direct` (straight to Mathpix): log-normal, median 185 ms, p90 290 (σ 0.35), kept
/// within 110–700 — the 24 real reads of 2026-12-05.
final class LatencyDice: @unchecked Sendable {
    private let lock = NSLock()
    private var rng: SplitMix
    let network: ReadEarlyBench.Network

    init(seed: UInt64, network: ReadEarlyBench.Network = .proxied) {
        rng = SplitMix(seed: seed)
        self.network = network
    }

    func next() -> Duration {
        lock.withLock {
            let u1 = max(1e-9, Double(rng.next() % 1_000_000) / 1_000_000)
            let u2 = Double(rng.next() % 1_000_000) / 1_000_000
            let z = sqrt(-2 * log(u1)) * cos(2 * .pi * u2)
            switch network {
            case .proxied: return .milliseconds(Int(min(650, max(250, 400 + 60 * z))))
            case .direct: return .milliseconds(Int(min(700, max(110, 185 * exp(0.35 * z)))))
            }
        }
    }
}

/// The same replay against the LOCAL stack's real routes (`/api/live/recognize` → Mathpix, and with
/// `LIVE_DIRECT_READER=mathpix-session` on the dev server, POST /api/live/reader-token and Mathpix
/// straight), never production: one chain in two hands per configuration, a fresh loop each (nothing
/// from the cache). About 10 real reads a configuration. Skipped unless LIVE_BENCH_REAL=1:
///
///     TEST_RUNNER_LIVE_BENCH_REAL=1 TEST_RUNNER_AGATHON_API_URL=http://localhost:3801 \
///     TEST_RUNNER_SUPABASE_URL=http://127.0.0.1:54321 TEST_RUNNER_SUPABASE_ANON_KEY=<local anon key> \
///     xcodebuild test-without-building -scheme AgathonLive -only-testing:AgathonLiveTests/ReadEarlyRealBench …
@MainActor
@Suite(.serialized, .enabled(if: ProcessInfo.processInfo.environment["LIVE_BENCH_REAL"] == "1"))
struct ReadEarlyRealBench {
    @Test func readingEarlyAgainstTheLocalStack() async throws {
        let env = ProcessInfo.processInfo.environment
        let environment = try AgathonEnvironment.resolve(environment: env, allowOverrides: true)
        try #require(environment.isLocal, "only against the local stack")
        let backend = AgathonBackend(environment: environment, release: AppRelease(version: "0", build: "speed-bench"), authStorage: InMemoryAuthStorage())
        backend.auth.start()
        try await backend.auth.signIn(email: env["AGATHON_TEST_EMAIL"] ?? "qa-student@example.com", password: env["AGATHON_TEST_PASSWORD"] ?? "password123")
        // through the route only, and the app's own (the backend's shared direct reader)
        let routed = LiveAPIServices(api: backend.api, live: backend.live, backend: backend, direct: nil)
        let app = LiveAPIServices(backend: backend)
        _ = try? await app.capabilities()
        app.prepareReads()
        await app.direct?.settle()
        let direct = app.direct?.sessionLive ?? false
        print("BENCH real direct session live: \(direct)")
        _ = try await TestBrain.shared.load()
        let bench = ReadEarlyBench()
        let chain = ["2x + 3 = 11", "2x = 8", "x = 4"]
        struct Run {
            var name: String
            var services: LiveServices
            var hover: Bool
            var guesses: Bool
        }
        var runs = [Run(name: "route, early", services: routed, hover: false, guesses: false),
                    Run(name: "route, early + hover", services: routed, hover: true, guesses: false)]
        if direct {
            runs += [Run(name: "direct, early", services: app, hover: false, guesses: false),
                     Run(name: "direct+session", services: app, hover: false, guesses: true),
                     Run(name: "direct+session + hover", services: app, hover: true, guesses: true)]
        }
        if let only = env["LIVE_BENCH_ONLY"] { runs = runs.filter { $0.name.contains(only) } }
        for run in runs {
            var all: [ReadEarlyBench.ChainResult] = []
            for (h, hand) in ["clean", "slanted"].enumerated() {
                let config = ReadEarlyBench.Config(name: run.name, pace: .typical, early: true, hover: run.hover)
                let r = await bench.play(chain, hand: hand, config: config, brain: TestBrain.shared, seed: UInt64(2_000 + h), real: run.services, guesses: run.guesses)
                print("BENCH real \(run.name) hand=\(hand) read=\(r.readMs.map { Int($0) }) tick=\(r.markMs.map { Int($0) }) calls=\(r.calls) reads=\(r.realReads)")
                all.append(r)
            }
            bench.report(ReadEarlyBench.Config(name: "\(run.name) (real Mathpix)", pace: .typical, early: true, hover: run.hover), all)
        }
        try await backend.auth.signOut(scope: .local)
    }
}

/// The engine's first calls in a fresh process (a cold launch, the first board): `Brain.load()`, then
/// the calls one read makes (clustering, the payload, analysing two lines), with and without
/// `Brain.warmUp()` first. Under `LIVE_BENCH=1` with the bench.
@MainActor
@Suite(.serialized, .enabled(if: ProcessInfo.processInfo.environment["LIVE_BENCH"] == "1"))
struct ColdEngineBench {
    func readCalls(_ brain: Brain) async throws -> Double {
        let board = TestBoard()
        board.kidWrites(KidHands.strokes("2x + 3 = 11", at: Vec2(200, 120)) + KidHands.strokes("2x = 8", at: Vec2(200, 230)))
        let strokes = board.store.kidStrokes(on: board.currentScreenID)
        let t0 = CACurrentMediaTime()
        let clusters = try await brain.clusterStrokes(ClusterRequest(strokes: strokes, zoom: 1))
        _ = try await brain.recognizerPayload(strokes.filter { (clusters.lines.last?.strokeIds ?? []).contains($0.id) })
        let first = try await brain.analyzeLine("2x + 3 = 11", context: AnalyzeContext(mode: .feedback))
        _ = try await brain.analyzeLine("2x = 8", context: AnalyzeContext(mode: .feedback, previous: first, original: first))
        return (CACurrentMediaTime() - t0) * 1000
    }

    @Test func theEnginesFirstCalls() async throws {
        let cold = Brain()
        let load = try await cold.load()
        let coldCalls = try await readCalls(cold)
        let again = try await readCalls(cold)
        let warm = Brain()
        _ = try await warm.load()
        let warmUp = try await warm.warmUp()
        let warmCalls = try await readCalls(warm)
        print(String(format: "BENCH engine load=%.0f ms (read %.0f, evaluate %.0f, engine %.0f) first_read_calls_cold=%.0f ms second=%.0f ms warmUp=%.0f ms first_read_calls_after_warmUp=%.0f ms",
                     load.totalMs, load.readMs, load.evaluateMs, load.engineMs, coldCalls, again, warmUp, warmCalls))
    }
}
